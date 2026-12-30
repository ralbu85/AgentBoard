from __future__ import annotations

import asyncio
import os
import shlex
import re
import socket
import sys
import uuid
from pathlib import Path
from functools import lru_cache

from wcwidth import wcwidth

from . import config
from .terminal_geometry import FrameText

TMUX_TIMEOUT = 5.0


class TmuxInputError(RuntimeError):
    pass


class TmuxSpawnError(RuntimeError):
    pass


def exactly(session_name: str) -> str:
    """The session of this very name, for `-t`. A bare name also finds the one session
    that starts with it, so what was meant for an ended `term-4` reached `term-48`."""
    return f"={session_name}:"


async def tmux_run(args: list[str], timeout: float = TMUX_TIMEOUT, *,
                   input_data: bytes | None = None, check: bool = False, partial: bool = False) -> str:
    proc = await asyncio.create_subprocess_exec(
        "tmux", *args,
        stdin=asyncio.subprocess.PIPE if input_data is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, _ = await asyncio.wait_for(proc.communicate(input_data), timeout=timeout)
        if check and proc.returncode != 0:
            raise TmuxInputError('터미널에 입력을 전달하지 못했습니다. 연결 상태를 확인해 주세요.')
        return stdout.decode("utf-8", errors="replace") if partial or proc.returncode == 0 else ""
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except ProcessLookupError:
            pass  # exited between the timeout and the kill — nothing to reap
        await proc.wait()
        if check:
            raise TmuxInputError('터미널 입력 전송 시간이 초과됐습니다. 입력창 내용을 유지합니다.') from None
        return ""


async def is_alive(session_name: str) -> bool:
    proc = await asyncio.create_subprocess_exec(
        "tmux", "has-session", "-t", exactly(session_name),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.DEVNULL,
    )
    await proc.wait()
    return proc.returncode == 0


async def capture_pane(session_name: str, lines: int = 50, ansi: bool = True,
                       end: int | None = None) -> str:
    # -S -lines: start `lines` rows up in the scrollback. -E <end>: stop at that
    # row (line 0 = top of the visible screen, negatives = history). `end=-1`
    # captures history ONLY (everything above the current screen).
    args = ["capture-pane", "-t", exactly(session_name), "-p", "-S", f"-{lines}"]
    if end is not None:
        args += ["-E", str(end)]
    if ansi:
        args.append("-e")
    return await tmux_run(args)


# Separates capture text from the cursor line in capture_with_cursor's chained
# output, and one pane's rows from the next one's in `tails`. Pane content never contains C0 controls (tmux stores printable cells).
_CURSOR_SENTINEL = "\x01"
_JOINED_SENTINEL = "\x02\n"
_ANSI_CAPTURE = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]|\x1b[()][0-2A-Z]')


async def tails(names: list[str], lines: int = 20) -> dict[str, str]:
    """What `capture_pane` gives for each of many sessions, by name: one tmux command for
    40 of them (tmux takes 16 KB of arguments). It stops at a session that is gone, which
    is left out, and goes on after it."""
    rows: dict[str, str] = {}
    while names:
        some, args = names[:40], []
        for session_name in some:
            args += ["capture-pane", "-t", exactly(session_name), "-p", "-S", f"-{lines}", "-e", ";",
                     "display-message", "-t", exactly(session_name), "-p", _CURSOR_SENTINEL, ";"]
        found = (await tmux_run(args[:-1], partial=True)).split(_CURSOR_SENTINEL + "\n")[:-1]
        rows.update(zip(some, found))
        names = names[len(found) + (len(found) < len(some)):]
    return rows


_width = lru_cache(maxsize=16384)(lambda char: max(0, wcwidth(char, unicode_version='11.0.0')))


@lru_cache(maxsize=16384)
def _cells(logical: str, cols: int) -> tuple[str, ...] | None:
    """A line of a -J capture cut where the pane ran out of cells; None where the
    widths can't be the pane's. A snapshot has thousands of lines, nearly all of
    them the last snapshot's too: measured letter by letter each time, one held
    the whole server for 0.15 s, twice a second while an agent wrote."""
    if logical.isascii() and logical.isprintable():
        return tuple(logical[i:i + cols] for i in range(0, len(logical), cols)) or ('',)
    if 2 * len(logical) <= cols:
        return (logical,)
    chunks, current, used = [], '', 0
    for char in logical:
        size = _width(char)
        if size and used == cols:
            chunks.append(current); current, used = '', 0
        if used + size > cols:
            # A wide glyph that didn't fit the last column starts the next
            # row. After a resize, tmux's reflow leaves that cell out of -J.
            if size != 2 or used != cols - 1:
                return None
            chunks.append(current); current, used = '', 0
        current += char; used += size
    return (*chunks, current)


def _with_soft_wraps(body: str, joined: str, cols: int) -> FrameText:
    """Recover only boundaries verified by tmux's -J capture, never by prose heuristics.

    -J preserves padding while joining soft-wrapped rows. Validate each physical
    row against the ordinary capture; on Unicode/version disagreement retain the
    original frame without guessing which explicit newlines could be removed.
    """
    rows = body.removesuffix('\n').split('\n')
    plain = [_ANSI_CAPTURE.sub('', row) for row in rows]
    wrapped, padded, index = [], list(rows), 0
    for logical in joined.removesuffix('\n').split('\n'):
        chunks = _cells(logical, cols)
        if chunks is None:
            return FrameText(body)
        for offset, chunk in enumerate(chunks):
            # -J folds an empty soft-wrapped row into the line above it (an
            # app's redraw after a resize leaves these behind).
            while offset == 0 and index and index < len(rows) and not plain[index] and chunk.strip(' '):
                wrapped.append(index - 1); index += 1
            if index >= len(rows) or chunk.rstrip(' ') != plain[index].rstrip(' '):
                return FrameText(body)
            if offset < len(chunks)-1:
                wrapped.append(index)
                # Ordinary capture trims spaces at the margin. Restore those
                # verified by -J before a mobile client joins these rows.
                padding = len(chunk) - len(plain[index])
                padded[index] += ' ' * max(0, padding)
            index += 1
    if index != len(rows):
        return FrameText(body)
    return FrameText('\n'.join(padded)+'\n', wrapped)


async def capture_with_cursor(session_name: str, ansi: bool = True, lines: int = 0) -> tuple[str, tuple[int, int, bool] | None]:
    """Screen (optionally with history) + cursor in ONE tmux invocation.

    capture-pane output carries no cursor location, so frames rendered from it
    leave the client cursor at the end of the content — wrong place for typing.
    Chaining display-message onto the same call keeps the per-poll subprocess
    count unchanged. Returns (text, (x, y, visible)) with 0-based viewport
    coords, or (text, None) if the cursor line is missing (e.g. tmux error).
    """
    # Snapshot history and cursor must come from the same tmux command queue,
    # too. Reading the cursor before a second history capture races new output.
    args = ["capture-pane", "-t", exactly(session_name), "-p", "-S", f"-{lines}"]
    if ansi:
        args.append("-e")
    args += [";", "display-message", "-t", exactly(session_name), "-p", _JOINED_SENTINEL.rstrip('\n'),
             ";", "capture-pane", "-t", exactly(session_name), "-p", "-J", "-S", f"-{lines}",
             ";", "display-message", "-t", exactly(session_name), "-p",
             _CURSOR_SENTINEL + "#{cursor_x};#{cursor_y};#{cursor_flag};#{pane_width}"]
    raw = await tmux_run(args)
    body, sep, tail = raw.rpartition(_CURSOR_SENTINEL)
    if not sep:
        return raw, None
    parts = tail.strip().split(";")
    original, split, joined = body.partition(_JOINED_SENTINEL)
    if split:
        body = original
    try:
        if split and len(parts) >= 4:
            body = _with_soft_wraps(original, joined, int(parts[3]))
        return body, (int(parts[0]), int(parts[1]), parts[2] == "1")
    except (IndexError, ValueError):
        return body, None


async def history_info(session_name: str) -> tuple[int, int]:
    """(lines currently in the pane's scrollback, pane's scrollback capacity)."""
    raw = (await tmux_run([
        "display-message", "-t", exactly(session_name), "-p", "#{history_size}|#{history_limit}"
    ])).strip()
    parts = raw.split("|")
    size = int(parts[0]) if parts and parts[0].isdigit() else 0
    limit = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    return size, limit


async def send_keys(session_name: str, keys: str, literal: bool = False) -> None:
    args = ["send-keys", "-t", exactly(session_name)]
    if literal:
        args.append("-l")
    # End tmux options: literal '--' must be sent, and '--help' is text.
    args.append("--")
    args.append(keys)
    await tmux_run(args, check=True)


async def resize_window(session_name: str, cols: int, rows: int) -> None:
    await tmux_run(["resize-window", "-t", exactly(session_name), "-x", str(cols), "-y", str(rows)])


async def resize_window_height(session_name: str, rows: int) -> None:
    """Resize only height — safe, no scrollback reflow."""
    await tmux_run(["resize-window", "-t", exactly(session_name), "-y", str(rows)])


HOST = socket.gethostname()   # tmux titles a pane with it until a program writes a title


def clean_pane_title(title: str) -> str:
    if title.strip() == HOST:
        return ""
    # OSC titles can carry animated state, not part of the conversation name.
    title = re.sub(r"^[\s✳✻✽✶✢·●]+", "", title.strip())
    title = re.sub(r"^\[\s*[.!•*…]\s*\]\s*(?:(?:Action Required|Working|Thinking|Idle|Done)\s*\|\s*)?", "", title, flags=re.I)
    return title.strip()[:256]


_INFO = "#{pane_current_path}|#{pane_current_command}|#{session_created}|#{pane_pid}|#{alternate_on}|#{pane_title}"


async def display_info(session_name: str) -> dict:
    return _info(await tmux_run(["display-message", "-t", exactly(session_name), "-p", _INFO]))


async def every_info() -> dict[str, dict]:
    """`display_info` of every live session, by name, in one tmux command. Nothing: the server is down."""
    raw = await tmux_run(["list-sessions", "-F", "#{session_name}|" + _INFO])
    return {name: _info(info) for name, _, info in (line.partition("|") for line in raw.split("\n")) if info}


def _info(raw: str) -> dict:
    parts = raw.strip().split("|", 5)
    process = parts[1] if len(parts) > 1 else ""
    return {
        "cwd": parts[0] if len(parts) > 0 else "",
        "process": "claude" if process == GUARD_NAME else process,
        "created_at": int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else 0,
        "pid": int(parts[3]) if len(parts) > 3 and parts[3].isdigit() else 0,
        # 1 while a full-screen app (vim/less/TUI) holds the alternate screen —
        # that buffer has no scrollback, so the client can't scroll it.
        "alt_screen": parts[4] == "1" if len(parts) > 4 else False,
        "auto_title": clean_pane_title(parts[5]) if len(parts) > 5 else "",
    }


async def list_sessions() -> list[dict]:
    raw = await tmux_run(["list-sessions", "-F", "#{session_name}|#{session_created}|#{pane_current_path}"])
    results = []
    for line in raw.strip().splitlines():
        parts = line.split("|")
        if len(parts) >= 3:
            results.append({"sessionName": parts[0], "createdAt": parts[1], "cwd": parts[2]})
    return results


async def last_output() -> dict[str, int]:
    """When each session's window last changed, by session name (seconds)."""
    raw = await tmux_run(["list-windows", "-a", "-F", "#{session_name}|#{window_activity}"])
    rows = [line.rsplit("|", 1) for line in raw.splitlines()]
    return {row[0]: int(row[1]) for row in rows if len(row) == 2 and row[1].isdigit()}


async def pipe_pane_start(session_name: str, fifo_path: str) -> None:
    # tmux runs the pipe-pane command via /bin/sh -c, so the path must be shell-quoted.
    await tmux_run(["pipe-pane", "-t", exactly(session_name), f"cat > {shlex.quote(fifo_path)}"])


async def pipe_pane_stop(session_name: str) -> None:
    await tmux_run(["pipe-pane", "-t", exactly(session_name)])


def _global_option_cmds() -> list[list[str]]:
    # history-limit is copied into a pane at creation time and alternate-screen
    # is checked when an app tries to enter it — both must be set BEFORE the
    # window/command exists to take effect.
    cmds = [["set-option", "-g", "history-limit", str(config.HISTORY_LIMIT)]]
    if config.NO_ALT_SCREEN:
        # Full-screen apps (Claude Code, vim, less) render into the normal
        # buffer instead → real tmux scrollback → client can scroll natively.
        cmds.append(["set-option", "-g", "-w", "alternate-screen", "off"])
    return cmds


async def apply_global_options() -> None:
    """Apply server-wide defaults (no-op if the tmux server isn't running)."""
    for cmd in _global_option_cmds():
        await tmux_run(cmd)


async def allow_alt_screen_exit(session_name: str) -> None:
    # `alternate-screen off` blocks the LEAVE sequence too, so a pane that
    # entered the alt-screen while the option was on gets stuck in it forever
    # (no scrollback accumulates). While a pane is in the alt-screen, a
    # window-LOCAL `on` lets the app's eventual exit be honored; the streamer
    # removes it again once the pane leaves (clear_alt_screen_override).
    await tmux_run(["set-option", "-w", "-t", exactly(session_name), "alternate-screen", "on"])


async def clear_alt_screen_override(session_name: str) -> None:
    """Drop the window-local override → back to the global `off` (blocks re-entry)."""
    await tmux_run(["set-option", "-w", "-t", exactly(session_name), "-u", "alternate-screen"])


GUARD_BIN = Path(__file__).resolve().parent / "bin"
GUARD_NAME = "agentboard-guard"


def session_env() -> str:
    # backend/bin first: a `claude` typed or launched there runs behind
    # screen_guard.py, which keeps the rows Claude Code's repaints erase.
    return ("export AGENTBOARD_SESSION=1 AGENTBOARD_PYTHON=" + shlex.quote(sys.executable)
            + " PATH=" + shlex.quote(str(GUARD_BIN)) + ':"$PATH"; ')


async def new_session(session_name: str, cwd: str, cmd: str, cols: int = 80, rows: int = 24) -> None:
    # One chained tmux invocation: start-server ; set options ; new-session.
    # Chaining (";" argv tokens) matters on a cold tmux server — separate
    # set-option calls would fail with "no server running" and the very first
    # session would miss the options.
    args: list[str] = ["start-server"]
    for c in _global_option_cmds():
        args += [";", *c]
    # tmux 3.0a does not support new-session -e. Export in the command shell
    # instead, so the flag reaches the clean terminal and compound profiles
    # without changing the environment of the server or existing sessions.
    # Born at its final size: a resize after the command has drawn would make
    # it draw again over what it printed.
    args += [";", "new-session", "-d", "-s", session_name, "-c", cwd,
             "-x", str(cols), "-y", str(rows),
             session_env() + cmd]
    # A cold tmux server (first session ever, or right after the last session
    # died) can take well over the default timeout to fork on a loaded box —
    # the first spawn after "kill all" used to fail spuriously.
    try:
        await tmux_run(args, timeout=15.0, check=True)
    except TmuxInputError as exc:
        raise TmuxSpawnError('터미널을 생성하지 못했습니다. 작업 폴더와 시작 명령을 확인해 주세요.') from exc


async def kill_session(session_name: str) -> None:
    await tmux_run(["kill-session", "-t", exactly(session_name)])


async def paste_text(session_name: str, text: str) -> None:
    """Paste one block, preserving newlines and the application's paste mode."""
    # A private named buffer prevents concurrent sends using another request's
    # text. stdin also avoids writing prompts to predictable temporary files.
    buffer = 'agentboard-input-' + uuid.uuid4().hex
    try:
        await tmux_run(['load-buffer', '-b', buffer, '-'], input_data=text.encode('utf-8'), check=True)
        # Default paste-buffer converts LF to CR (submit). -r preserves LF;
        # -p brackets the block when the application requests bracketed paste.
        await tmux_run(['paste-buffer', '-b', buffer, '-t', exactly(session_name), '-d', '-p', '-r'], check=True)
    except BaseException:
        await tmux_run(['delete-buffer', '-b', buffer])
        raise


async def pane_size(session_name: str) -> tuple[int, int] | None:
    raw = await tmux_run(['display-message', '-p', '-t', exactly(session_name), '#{pane_width};#{pane_height}'])
    try:
        cols, rows = raw.strip().split(';')
        return int(cols), int(rows)
    except (ValueError, TypeError):
        return None
