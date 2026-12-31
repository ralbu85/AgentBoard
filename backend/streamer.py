"""
Terminal output streaming via pipe-pane → FIFO → asyncio.

Each session gets:
  - A named FIFO at /tmp/agentboard-fifo-{session_name}
  - An asyncio task that reads the FIFO and broadcasts output
  - A ring buffer (last 8KB) for state detection

Snapshot (session switch): one-shot capture-pane with full history.
Background poll (1s): metadata + state detection for inactive sessions.
"""
from __future__ import annotations

import asyncio
import os
from typing import Callable

from .terminal_geometry import viewports, frame_meta, stable, FrameText
from . import tmux, config, ended
from .logger import log
from .state_detector import detect_state, has_busy_indicator, activity_signature, completion_signature

_broadcast: Callable | None = None
_active_ids: dict[int, str] = {}             # ws_id → session id (per-client)
_tasks: dict[str, asyncio.Task] = {}         # id → FIFO reader task
_buffers: dict[str, bytearray] = {}          # id → ring buffer
_last_screen: dict[str, str] = {}            # id → last capture for diffing
_last_broadcast_time: dict[str, float] = {}  # id → last broadcast monotonic time
_last_change_at: dict[str, float] = {}       # id → monotonic time of last output change
_last_state_check: dict[str, float] = {}     # id → monotonic time of last state check
_last_history_size: dict[str, int] = {}      # id → tmux #{history_size} at last poll
_last_hist_edge: dict[str, str] = {}         # id → last scrollback line (growth signal at the cap)
_last_cursor: dict[str, tuple | None] = {}   # id → last pane cursor (x, y, visible)
_last_wraps: dict[str, tuple | None] = {}    # same cells can gain/lose a soft boundary
_last_snapshot_at: dict[str, float] = {}     # id → last history-growth snapshot time
_alt_override: set[str] = set()              # ids with a window-local alternate-screen override

import re as _re
import time as _time

STATE_CHECK_INTERVAL = 0.5  # check state every 500ms even if output unchanged

RING_SIZE = 8192
ACTIVE_POLL_MS = 80
BG_POLL_MS = 1000
MIN_BROADCAST_INTERVAL = 0.08  # 80ms min between broadcasts per session
# Min seconds between history-growth re-snapshots. While a session streams,
# history grows on nearly every poll; unthrottled that is a full multi-thousand-
# line ANSI snapshot every 80 ms. Between snapshots the cheap `screen` frames
# keep the visible area fresh, so scrollback catch-up can lag safely.
SNAPSHOT_MIN_INTERVAL = float(os.getenv("AGENTBOARD_SNAPSHOT_MIN_INTERVAL", "0.5"))

# Active poll dynamically slows when the primary session has been quiet.
# Saves CPU on idle dashboards while staying responsive when output is flowing.
_ACTIVE_POLL_TIERS = (
    (1.0, 0.08),    # output within last 1s → 80ms
    (5.0, 0.20),    # 1–5s quiet → 200ms
    (30.0, 0.50),   # 5–30s quiet → 500ms
)
_ACTIVE_POLL_IDLE_S = 1.0  # >30s quiet → 1000ms

# What was typed shows once its program has drawn it, a few ms after the key. A
# session at rest is looked at once a second, so the letter stood unseen for up
# to that long: a key wakes the loop, and counts as a change for how often it looks.
KEY_ECHO_S = 0.03
_typed_at: dict[str, float] = {}
_wake: asyncio.Event | None = None

def typed(id: str):
    _typed_at[id] = _time.monotonic()
    if _wake:
        _wake.set()

def _active_sleep_for(primary_id: str | None) -> float:
    if not primary_id:
        return ACTIVE_POLL_MS / 1000
    last_change = _last_change_at.get(primary_id)
    if last_change is None:
        return ACTIVE_POLL_MS / 1000
    # A quiet primary must not slow down another visible pane or a pending
    # state transition. Keep debounce, but sample it promptly.
    active_ids = get_active_session_ids()
    if any(sid in _pending_state for sid in active_ids):
        return ACTIVE_POLL_MS / 1000
    last_change = max((max(_last_change_at.get(sid, last_change), _typed_at.get(sid, 0)) for sid in active_ids), default=last_change)
    idle_for = _time.monotonic() - last_change
    for threshold, sleep_s in _ACTIVE_POLL_TIERS:
        if idle_for < threshold:
            return min(sleep_s, STATE_CHECK_INTERVAL) if len(active_ids) > 1 else sleep_s
    return STATE_CHECK_INTERVAL if len(active_ids) > 1 else _ACTIVE_POLL_IDLE_S

# Strip cursor visibility/position codes that cause false diffs (cursor blink)
_CURSOR_RE = _re.compile(r'\x1b\[\??(25[hl]|\d*[ABCDHJ])')

def _strip_cursor(s: str) -> str:
    return _CURSOR_RE.sub('', s)


def _wrap_signature(text):
    rows = getattr(text, 'wrapped_rows', None)
    return tuple(rows) if rows is not None else None

# Whether a browser shows only a session's screen rows (the strip under a
# conversation), not what scrolled off above them. The browsers' socket tells.
_screen_only: Callable[[int, str], bool] = lambda ws_id, id: False


def set_screen_only(fn: Callable[[int, str], bool]):
    global _screen_only
    _screen_only = fn


def shows_history(id: str) -> bool:
    """Whether anyone viewing this session has its history on the screen. Making
    it costs 0.1 s of tmux's time and hundreds of KB, twice a second while an
    agent writes, and agents are read in their conversation."""
    viewers = local_viewers(id)
    return not viewers or any(not _screen_only(ws_id, id) for ws_id in viewers)


def set_broadcast(fn: Callable):
    global _broadcast
    _broadcast = fn

_last_active_id: str | None = None  # most recently activated session

def set_active(id: str | None, ws_id: int = 0):
    """Track active session per client (ws_id)."""
    global _last_active_id
    if id:
        _active_ids[ws_id] = id
        _last_active_id = id
    else:
        _active_ids.pop(ws_id, None)

def remove_client(ws_id: int):
    """Clean up when a WS client disconnects."""
    _active_ids.pop(ws_id, None)
    viewports.release(ws_id)

def get_active_session_ids() -> set[str]:
    """Return all session IDs that any client is actively viewing."""
    return set(_active_ids.values()) | viewports.sessions()


def local_viewers(local_id: str) -> list[int]:
    """ws_ids currently viewing this LOCAL session — targets for its per-session
    frames (screen/snapshot), so we don't fan them out to browsers looking
    elsewhere. Remote sessions are keyed separately in ws._ws_remote."""
    return list({wsid for wsid, sid in _active_ids.items() if sid == local_id} | set(viewports.viewers(local_id)))

def broadcast(msg: dict):
    if msg.get('type') in ('screen', 'snapshot'):
        from .sessions import store
        msg = {**frame_meta(store.get(msg.get('id', '')), msg.get('data')), **msg}
    if _broadcast:
        _broadcast(msg)


# ── FIFO lifecycle ──

def _fifo_path(session_name: str) -> str:
    return str(config.FIFO_DIR / f"agentboard-fifo-{session_name}")


async def start_stream(id: str, session_name: str):
    if id in _tasks:
        return
    fifo = _fifo_path(session_name)

    # Clean stale FIFO
    try:
        os.unlink(fifo)
    except FileNotFoundError:
        pass
    os.mkfifo(fifo)

    await tmux.pipe_pane_start(session_name, fifo)
    _buffers[id] = bytearray()
    _tasks[id] = asyncio.create_task(_read_fifo(id, session_name, fifo))


async def stop_stream(id: str, session_name: str):
    task = _tasks.pop(id, None)
    if task:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    await tmux.pipe_pane_stop(session_name)
    fifo = _fifo_path(session_name)
    try:
        os.unlink(fifo)
    except FileNotFoundError:
        pass
    _buffers.pop(id, None)
    _last_screen.pop(id, None)
    _last_change_at.pop(id, None)
    _typed_at.pop(id, None)
    _last_state_check.pop(id, None)
    _last_history_size.pop(id, None)
    _last_hist_edge.pop(id, None)
    _last_cursor.pop(id, None)
    _last_wraps.pop(id, None)
    _last_snapshot_at.pop(id, None)
    _alt_override.discard(id)
    _state_samples.pop(id, None)
    _pending_state.pop(id, None)


async def _read_fifo(id: str, session_name: str, fifo: str):
    loop = asyncio.get_event_loop()
    fd = None
    try:
        # Open FIFO in non-blocking mode
        fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)
        reader = asyncio.StreamReader()
        transport, _ = await loop.connect_read_pipe(
            lambda: asyncio.StreamReaderProtocol(reader), os.fdopen(fd, 'rb', 0)
        )
        fd = None  # transport owns the fd now

        while True:
            data = await reader.read(4096)
            if not data:
                # FIFO writer closed — check if session still alive
                transport.close()
                from .sessions import store
                s = store.get(id)
                if not s or s.status in ("stopped", "completed"):
                    break
                if not await tmux.is_alive(session_name):
                    break
                await asyncio.sleep(0.5)
                fd = os.open(fifo, os.O_RDONLY | os.O_NONBLOCK)
                reader = asyncio.StreamReader()
                transport, _ = await loop.connect_read_pipe(
                    lambda: asyncio.StreamReaderProtocol(reader), os.fdopen(fd, 'rb', 0)
                )
                fd = None
                continue

            # Update ring buffer (used for state detection only)
            buf = _buffers.get(id)
            if buf is not None:
                buf.extend(data)
                if len(buf) > RING_SIZE:
                    del buf[:len(buf) - RING_SIZE]

    except asyncio.CancelledError:
        pass
    except Exception:
        log.exception("FIFO reader crashed for session id=%s name=%s", id, session_name)
    finally:
        if fd is not None:
            try:
                os.close(fd)
            except OSError:
                pass


def _cursor_suffix(current_body: str, cur: tuple[int, int, bool] | None) -> str:
    """ANSI tail that parks the client cursor where tmux's pane cursor is.

    Appended AFTER the frame content, when the client cursor rests at the end
    of the content's last line — so it positions RELATIVELY (CR, then up/down,
    then forward). Relative moves need no knowledge of the client's row count,
    which makes the same suffix correct for both `screen` frames (written from
    the viewport top) and snapshots (current screen written last).

    current_body: the frame's current-screen portion without the capture
    delimiter, preserving empty rows — the last line is where writing ends.
    """
    if cur is None:
        return ""
    x, y, visible = cur
    lines = current_body.count("\n") + 1 if current_body else 1
    seq = "\r"
    dy = (lines - 1) - y
    if dy > 0:
        seq += f"\x1b[{dy}A"
    elif dy < 0:
        # Cursor sits below the last content line (blank rows were stripped).
        # CUD clamps at the viewport bottom — close enough for that rare case.
        seq += f"\x1b[{-dy}B"
    if x > 0:
        seq += f"\x1b[{x}C"
    return seq + ("\x1b[?25h" if visible else "\x1b[?25l")


# ── Snapshots ──

# Max scrollback lines carried in a snapshot. Caps snapshot weight while still
# giving deep scroll-up history. (Configurable via env for heavy/light setups.)
SNAPSHOT_HISTORY = int(os.getenv("AGENTBOARD_SNAPSHOT_HISTORY", "2000"))


async def _normal_snapshot_body(session_name: str) -> str:
    """History + current screen for a normal pane, in ONE atomic capture.

    Must be a single `capture-pane -S -N` (no `-E`): capturing the visible
    screen and the history in two separate tmux calls RACES while the pane
    streams — any line that scrolls from the visible area into history between
    the two captures lands in BOTH, and shows up duplicated when the user
    scrolls up. One capture sees a single consistent buffer, so the seam can't
    duplicate (and empty history just yields the visible screen — no clamping).
    """
    full = await tmux.capture_pane(session_name, lines=SNAPSHOT_HISTORY, ansi=True)
    # Keep empty source rows: tall clients anchor the last source-height rows
    # below the history. Only the capture delimiter is removed.
    return full.removesuffix("\n").replace("\n", "\r\n")


async def _capture_snapshot(session_name: str, alt: bool, rows: int):
    """Capture history, current rows and cursor together; never mix two frames."""
    full, cur = await tmux.capture_with_cursor(
        session_name, lines=0 if alt else SNAPSHOT_HISTORY,
    )
    if not full:
        return "", "", cur
    body = full.removesuffix("\n")
    current = "\n".join(body.split("\n")[-rows:])
    data = FrameText(body.replace("\n", "\r\n") + _cursor_suffix(current, cur), getattr(full, 'wrapped_rows', None))
    first_current = max(0, body.count('\n')+1-rows)
    wraps = getattr(full, 'wrapped_rows', None)
    visible = FrameText(current+'\n', [row-first_current for row in wraps if row>=first_current] if wraps is not None else None)
    return data, visible, cur


def _combine_snapshot(history: str, current: str) -> str:
    """Join pre-captured history + current with CRLF. Kept for callers that
    already hold a consistent pair; live snapshots use _normal_snapshot_body
    (one atomic capture) to avoid the two-call race."""
    h = history.rstrip("\n")
    c = current.rstrip("\n")
    body = (h + "\n" + c) if h else c
    return body.replace("\n", "\r\n")


async def get_snapshot(id: str, session_name: str, ws_id: int = 0) -> str:
    """What a browser that turns to a session gets: its history and screen, or
    the screen alone where only that is shown."""
    from .sessions import store
    s = store.get(id)
    revision = getattr(s, 'grid_revision', 0)
    if not s or not stable(s, revision):
        return ""

    info_str = await tmux.display_info(session_name)
    alt = info_str.get("alt_screen", False)
    combined, current, cur = await _capture_snapshot(
        session_name, alt or _screen_only(ws_id, id), getattr(s, 'display_rows', 40),
    )
    hist_size = 0
    try:
        hist_size, _ = await tmux.history_info(session_name)
    except Exception as e:
        log.debug("history size fetch failed for %s: %s", session_name, e)
    if not stable(s, revision):
        return ''

    _update_info(id, s, info_str)
    # Viewing/resizing a session is not evidence of a new agent turn.
    # Only the regular state observers may advance the state machine.
    # Cache the visible capture so the next poll doesn't see a diff and re-broadcast.
    _last_screen[id] = _strip_cursor(current)
    _last_cursor[id] = cur
    _last_wraps[id] = _wrap_signature(current)

    # Sync history baseline so the next active poll doesn't re-broadcast
    # scrollback already included in this snapshot
    try:
        _last_history_size[id] = hist_size
        _last_hist_edge[id] = (
            await tmux.capture_pane(session_name, lines=5, ansi=False, end=-1)
        ) if hist_size > 0 else ""
    except Exception as e:
        log.debug("history baseline sync failed for %s: %s", session_name, e)

    return combined if stable(s, revision) else ''


async def poll_now(id: str):
    """Right after a key or a message: what is there already, and the loop looks again soon."""
    typed(id)
    from .sessions import store
    s = store.get(id)
    if not s or s.status in ("stopped", "completed"):
        return
    try:
        revision = getattr(s, 'grid_revision', 0)
        if not stable(s, revision):
            return
        output, cur = await tmux.capture_with_cursor(s.session_name)
        if not stable(s, revision):
            return
        stripped = _strip_cursor(output)
        if stripped != _last_screen.get(id) or cur != _last_cursor.get(id) or _wrap_signature(output) != _last_wraps.get(id):
            _last_screen[id] = stripped
            _last_cursor[id] = cur
            _last_wraps[id] = _wrap_signature(output)
            _last_change_at[id] = _time.monotonic()
            body = output.removesuffix("\n")
            broadcast({"type": "screen", "id": id, **frame_meta(s),
                       "data": FrameText(body.replace("\n", "\r\n") + _cursor_suffix(body, cur), getattr(output, 'wrapped_rows', None))})
        _last_state_check[id] = _time.monotonic()
        _detect_state(id, s, output)
    except Exception as e:
        log.debug("poll_now capture failed for %s: %s", s.session_name, e)


# ── Background polling ──

async def _poll_active():
    global _wake
    _wake = asyncio.Event()
    primary: str | None = None
    while True:
        try:
            await asyncio.wait_for(_wake.wait(), _active_sleep_for(primary))
            _wake.clear()
            await asyncio.sleep(KEY_ECHO_S)
        except asyncio.TimeoutError:
            pass
        active_ids = list(get_active_session_ids())
        if not active_ids:
            primary = None
            continue

        # Sample every visible secondary at least once per state interval.
        # Round-robin every third primary poll starved split panes for seconds.
        primary = _last_active_id if _last_active_id in active_ids else active_ids[0]
        now = _time.monotonic()
        to_poll = [primary] + [sid for sid in active_ids if sid != primary
                              and now - _last_state_check.get(sid, -1) >= STATE_CHECK_INTERVAL]

        from .sessions import store
        now = _time.monotonic()
        for sid in to_poll:
            s = store.get(sid)
            if not s or s.status in ("stopped", "completed"):
                continue
            try:
                # Detect scrollback growth: lines that scrolled off visible since
                # the last poll. capture-pane(lines=0) only sees the post-burst
                # viewport, so a fast burst (e.g. `cat largefile`) loses everything
                # above it. When history grew, re-snapshot atomically — writeSnapshot
                # rebuilds scrollback + visible in one write and preserves the
                # ordering, sidestepping the cursor games that an append-style stream
                # would require.
                # Nobody shows the history: the screen below is all there is to send.
                history = shows_history(sid)
                current_hist = (await tmux.history_info(s.session_name))[0] if history else 0
                # #{history_size} alone is NOT a reliable growth signal: at the
                # history-limit cap tmux trims the oldest lines in batches, so
                # the size oscillates (and even shrinks) while new lines keep
                # scrolling in. The bottom of the scrollback, however, only
                # changes when new lines scroll off the visible screen (trims
                # eat the top) — so compare the last few history lines as the
                # primary signal, size growth as a cheap secondary.
                edge = ""
                if current_hist > 0:
                    edge = await tmux.capture_pane(s.session_name, lines=5, ansi=False, end=-1)
                last_hist = _last_history_size.get(sid) if history else None
                last_edge = _last_hist_edge.get(sid) if history else None
                grew = (last_edge is not None and edge != last_edge) or \
                       (last_hist is not None and current_hist > last_hist)

                if grew and now - _last_snapshot_at.get(sid, 0.0) >= SNAPSHOT_MIN_INTERVAL:
                    # Scrollback grew — re-snapshot (throttled, see
                    # SNAPSHOT_MIN_INTERVAL). Alt-screen: current only (its
                    # scrollback isn't in tmux); normal: history + current screen.
                    revision = getattr(s, 'grid_revision', 0)
                    if not stable(s, revision):
                        continue
                    snapshot_data, visible, cur = await _capture_snapshot(
                        s.session_name, s.alt_screen, getattr(s, 'display_rows', 40),
                    )
                    if not stable(s, revision):
                        continue
                    if snapshot_data:
                        broadcast({"type": "snapshot", "id": sid, "data": snapshot_data, **frame_meta(s)})
                        _last_broadcast_time[sid] = now
                    _last_snapshot_at[sid] = now
                    _last_screen[sid] = _strip_cursor(visible)
                    _last_cursor[sid] = cur
                    _last_wraps[sid] = _wrap_signature(visible)
                    _last_history_size[sid] = current_hist
                    _last_hist_edge[sid] = edge
                    _last_change_at[sid] = now
                    _last_state_check[sid] = now
                    _detect_state(sid, s, visible, 0.0)
                    continue

                if not grew:
                    # No growth pending — advance the baselines. (While a growth
                    # snapshot is throttled, keep the old baseline so the growth
                    # is retried on the next poll; the screen frame below keeps
                    # the visible area fresh in the meantime.)
                    _last_history_size[sid] = current_hist
                    _last_hist_edge[sid] = edge

                revision = getattr(s, 'grid_revision', 0)
                if not stable(s, revision):
                    continue
                output, cursor = await tmux.capture_with_cursor(s.session_name)
                if not stable(s, revision):
                    continue
                stripped = _strip_cursor(output)
                # Cursor moves count as changes too — e.g. arrowing through a
                # prompt moves the cursor without altering any content.
                changed = stripped != _last_screen.get(sid) or cursor != _last_cursor.get(sid) or _wrap_signature(output) != _last_wraps.get(sid)

                if changed:
                    _last_screen[sid] = stripped
                    _last_cursor[sid] = cursor
                    _last_wraps[sid] = _wrap_signature(output)
                    _last_change_at[sid] = now
                    # Throttle: skip if last broadcast was too recent
                    if now - _last_broadcast_time.get(sid, 0) >= MIN_BROADCAST_INTERVAL:
                        _last_broadcast_time[sid] = now
                        body = output.removesuffix("\n")
                        broadcast({"type": "screen", "id": sid, **frame_meta(s),
                                   "data": FrameText(body.replace("\n", "\r\n") + _cursor_suffix(body, cursor), getattr(output, 'wrapped_rows', None))})

                # Check state periodically (not just on change)
                if changed or (now - _last_state_check.get(sid, 0) > STATE_CHECK_INTERVAL):
                    _last_state_check[sid] = now
                    stable_for = now - _last_change_at.get(sid, 0)
                    _detect_state(sid, s, output, stable_for)
            except Exception as e:
                log.debug("active poll failed for %s: %s", s.session_name, e)


def _background_stability(samples: dict, id: str, output: str, now: float) -> float:
    cleaned = _strip_cursor(output)
    previous, changed_at = samples.get(id, (None, now))
    if previous != cleaned:
        changed_at = now
    samples[id] = (cleaned, changed_at)
    return now - changed_at


async def _poll_background():
    from .sessions import store
    samples: dict[str, tuple[str, float]] = {}
    while True:
        await asyncio.sleep(BG_POLL_MS / 1000)
        # Taken before tmux is asked: a session started meanwhile isn't in its answer.
        sessions = [(id, s) for id, s in store.sessions.items() if s.status != "stopped"]
        # Two tmux commands for them all. Two for each took most of the server's time
        # (tmux.tails): 304 ms of CPU a round for 20 sessions, against 20.
        try:
            live = await tmux.every_info()
            tails = await tmux.tails([s.session_name for id, s in sessions
                                      if s.session_name in live and id not in get_active_session_ids()])
        except OSError as e:
            log.warning("sessions could not be read: %s", e)
            continue
        for stale in samples.keys() - store.sessions.keys():
            samples.pop(stale, None)
        for id, s in sessions:
            if store.sessions.get(id) is not s:
                continue
            if s.session_name not in live:
                if s.status != "completed":
                    s.status = "completed"
                    s.ai_state = None
                    broadcast({"type": "status", "id": id, "status": "completed"})
                # Its shell was left (`exit`). Asked for by name on the next round: one
                # `list-sessions` that failed must not take every session out of the app.
                elif not await tmux.is_alive(s.session_name):
                    await stop_stream(id, s.session_name)
                    ended.let_go(store, broadcast, s, s.conversation)
                continue

            try:
                _update_info(id, s, live[s.session_name])
                if id in get_active_session_ids():   # its state is `_poll_active`'s
                    samples.pop(id, None)
                elif s.session_name in tails:
                    tail = tails[s.session_name]
                    _detect_state(id, s, tail, _background_stability(samples, id, tail, _time.monotonic()))
            except Exception as e:
                log.debug("background poll failed for %s: %s", s.session_name, e)


# ── Helpers ──

def _update_info(id: str, s, info: dict):
    s.pane_pid = info.get('pid', 0)
    process = info.get("process", "")
    created_at = info.get("created_at", 0)
    alt_screen = info.get("alt_screen", False)
    auto_title = info.get("auto_title", "")

    # NOTE: cwd is intentionally NOT updated from the live pane. It's frozen at
    # spawn/recover time so a session stays grouped under the folder it was
    # created in — otherwise a shell `cd` (or a bashrc that cd's) would move the
    # session to another folder group and its tab would vanish mid-use.
    # NO_ALT_SCREEN blocks the alt-screen LEAVE sequence too, so a pane that
    # entered before the option was set would stay stuck in the alt grid
    # forever (no scrollback ever accumulates — exit+relaunch doesn't help).
    # While a pane is in the alt-screen, grant a window-local override so the
    # app's eventual exit is honored; re-block once it leaves. Converges every
    # stuck pane at its app's next exit.
    if config.NO_ALT_SCREEN:
        if alt_screen and id not in _alt_override:
            _alt_override.add(id)
            asyncio.create_task(tmux.allow_alt_screen_exit(s.session_name))
        elif not alt_screen and id in _alt_override:
            _alt_override.discard(id)
            asyncio.create_task(tmux.clear_alt_screen_override(s.session_name))

    # Re-broadcast info when process/uptime OR alt-screen state changes (the
    # latter drives the "full-screen — no scrollback" badge).
    if process != s.process or created_at != s.created_at or alt_screen != s.alt_screen or auto_title != getattr(s, "auto_title", ""):
        s.auto_title = auto_title
        s.process = process
        s.created_at = created_at
        s.alt_screen = alt_screen
        broadcast(s.info())


_state_samples: dict[str, tuple[str, float]] = {}
_pending_state: dict[str, tuple[str, float]] = {}


def _detect_state(id: str, s, output: str, stable_seconds: float = -1.0):
    now = _time.monotonic()
    signature = activity_signature(output)
    previous, changed_at = _state_samples.get(id, (None, now))
    if signature != previous:
        changed_at = now
        if previous is not None:
            s.last_activity_at = _time.time()
            if now - getattr(s, "_activity_sent", 0) >= 5:
                s._activity_sent = now
                broadcast({"type": "activity", "id": id, "lastActivityAt": s.last_activity_at})
    _state_samples[id] = (signature, changed_at)
    new_state = detect_state(output, s.process, now - changed_at)
    # A newly observed stable pane must not produce a synthetic working→done
    # event simply because its first capture is new to this observer.
    if s.ai_state is None and new_state == "working" and not has_busy_indicator(output):
        new_state = "idle"
    if new_state == s.ai_state:
        _pending_state.pop(id, None)
        return
    delay = (0.6 if has_busy_indicator(output) else 3.0) if new_state == "working" else (2.0 if new_state == "idle" and s.ai_state == "working" else 0.0)
    if delay:
        pending = _pending_state.get(id)
        if not pending or pending[0] != new_state:
            _pending_state[id] = (new_state, now)
            return
        if now - pending[1] < delay:
            return
    _pending_state.pop(id, None)
    if new_state == "idle" and s.ai_state == "working":
        s.completion_id = completion_signature(output, getattr(s, "submission_id", ""))
    s.ai_state = new_state
    broadcast({"type": "aiState", "id": id, "state": new_state,
               "completionId": getattr(s, "completion_id", "")})


# ── Lifecycle ──

_bg_tasks: list[asyncio.Task] = []

def start_polling():
    from .task_titles import poll as poll_task_titles
    _bg_tasks.append(asyncio.create_task(_poll_active()))
    _bg_tasks.append(asyncio.create_task(_poll_background()))
    _bg_tasks.append(asyncio.create_task(poll_task_titles()))


async def stop_all():
    for t in _bg_tasks:
        t.cancel()
    await asyncio.gather(*_bg_tasks, return_exceptions=True)
    for id in list(_tasks):
        from .sessions import store
        s = store.get(id)
        if s:
            await stop_stream(id, s.session_name)
    _bg_tasks.clear()
