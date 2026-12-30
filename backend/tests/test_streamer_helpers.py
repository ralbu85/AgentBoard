import asyncio
from types import SimpleNamespace

from backend import streamer
from backend.streamer import _combine_snapshot, _cursor_suffix, _strip_cursor


# ── get_snapshot must build the body from ONE atomic capture ──
# A separate history (`-E -1`) + visible stitch races while streaming: a line
# scrolling from the visible area into history between the two calls lands in
# both, duplicated on scroll-up. The single `-S -N` capture (no -E) can't dup;
# it also naturally covers empty history (just the visible screen).

class _FakeTmux:
    """Models the streaming race: the visible screen (capture_with_cursor) is a
    T1 view; a later `-E -1` history capture is a T2 view where a visible line
    has already scrolled into history. The atomic `-S -N` capture is one
    consistent view with no overlap."""
    def __init__(self):
        self.end_dash1_calls = 0     # the old racing history call
        self.atomic_calls = 0        # the new single history+visible call

    async def display_info(self, name):
        return {"process": "bash", "created_at": 1, "alt_screen": False}

    async def capture_with_cursor(self, name, ansi=True, lines=0):
        if lines:
            self.atomic_calls += 1
            return "hist-1\nvis-1\nvis-2\n", (0, 1, True)
        return "vis-1\nvis-2\n", (0, 1, True)          # T1 visible

    async def history_info(self, name):
        return 5, 50000

    async def capture_pane(self, name, lines=0, ansi=True, end=None):
        if end == -1 and lines <= 5:
            return "vis-2\n"                            # tiny edge probe (growth baseline)
        if end == -1:
            self.end_dash1_calls += 1                   # the old racing history stitch
            return "hist-1\nvis-1\n"                    # T2: vis-1 leaked in → would dup
        self.atomic_calls += 1
        return "hist-1\nvis-1\nvis-2\n"                 # atomic: consistent, no dup

    async def allow_alt_screen_exit(self, name): pass
    async def clear_alt_screen_override(self, name): pass


def _snapshot(monkeypatch):
    from backend.sessions import store
    fake = _FakeTmux()
    monkeypatch.setattr(streamer, "tmux", fake)
    s = SimpleNamespace(id="t-hist", session_name="term-t-hist", status="running",
                        process="bash", created_at=1, alt_screen=False,
                        ai_state=None, mem_kb=0, display_rows=2)
    store.sessions["t-hist"] = s
    try:
        return asyncio.run(streamer.get_snapshot("t-hist", s.session_name)), fake
    finally:
        store.sessions.pop("t-hist", None)


def test_snapshot_body_is_one_atomic_capture(monkeypatch):
    combined, fake = _snapshot(monkeypatch)
    assert fake.atomic_calls == 1        # single history+visible capture
    assert fake.end_dash1_calls == 0     # never the racing two-call stitch


def test_snapshot_has_no_duplicated_line(monkeypatch):
    combined, _ = _snapshot(monkeypatch)
    # vis-1 would appear twice with the old racing stitch; atomic capture = once
    assert combined.count("vis-1") == 1
    assert combined.index("hist-1") < combined.index("vis-2")


def test_snapshot_cursor_matches_the_same_captured_screen(monkeypatch):
    combined, _ = _snapshot(monkeypatch)
    # Cursor on the final screen row, not positioned using the history row count.
    assert combined.endswith('vis-2\r\x1b[?25h')


def test_snapshot_capture_includes_cursor_in_same_tmux_invocation(monkeypatch):
    from unittest.mock import AsyncMock
    from backend import tmux
    run = AsyncMock(return_value='history\nprompt\n\x012;0;1\n')
    monkeypatch.setattr(tmux, 'tmux_run', run)
    body, cursor = asyncio.run(tmux.capture_with_cursor('owned-fixture', lines=2000))
    assert body == 'history\nprompt\n' and cursor == (2, 0, True)
    run.assert_awaited_once()
    args = run.call_args.args[0]
    assert args[args.index('-S') + 1] == '-2000'
    assert 'display-message' in args and ';' in args


def test_alt_snapshot_uses_only_the_current_screen(monkeypatch):
    from unittest.mock import AsyncMock
    capture = AsyncMock(return_value=('prompt' + '\n' * 40, (6, 0, True)))
    monkeypatch.setattr(streamer.tmux, 'capture_with_cursor', capture)
    data, current, cursor = asyncio.run(streamer._capture_snapshot('owned-fixture', True, 40))
    capture.assert_awaited_once_with('owned-fixture', lines=0)
    assert data.count('\n') == 39 and current.count('\n') == 40
    assert data.endswith('\r\x1b[39A\x1b[6C\x1b[?25h')


# ── _combine_snapshot: history above, exact current screen at the bottom ──

def test_combine_history_then_current():
    assert _combine_snapshot("old1\nold2\n", "cur1\ncur2\n") == "old1\r\nold2\r\ncur1\r\ncur2"


def test_combine_empty_history_is_current_only():
    assert _combine_snapshot("", "cur\n") == "cur"


# ── _cursor_suffix: relative move from the end of the written content ──

def test_cursor_none_is_empty():
    assert _cursor_suffix("line1\nline2", None) == ""


def test_cursor_on_last_line():
    # 2 lines, cursor at row 1 (0-based) col 4, visible
    assert _cursor_suffix("line1\nline2", (4, 1, True)) == "\r\x1b[4C\x1b[?25h"


def test_cursor_rows_above():
    # 3 lines, cursor on the first line → up 2
    assert _cursor_suffix("a\nb\nc", (0, 0, True)) == "\r\x1b[2A\x1b[?25h"


def test_cursor_below_content_clamps_down():
    # 1 content line but cursor reported at row 3 (blank rows were stripped)
    assert _cursor_suffix("only", (2, 3, False)) == "\r\x1b[3B\x1b[2C\x1b[?25l"


def test_cursor_hidden_flag():
    assert _cursor_suffix("x", (0, 0, False)).endswith("\x1b[?25l")


def test_cursor_col_zero_emits_no_forward():
    assert "C" not in _cursor_suffix("x", (0, 0, True))


# ── _strip_cursor: diff-noise removal ──

def test_strip_cursor_removes_visibility_and_movement():
    s = "\x1b[?25hhello\x1b[2Aworld\x1b[?25l"
    assert _strip_cursor(s) == "helloworld"


def test_strip_cursor_keeps_colors():
    s = "\x1b[31mred\x1b[0m"
    assert _strip_cursor(s) == s


def test_snapshot_does_not_advance_agent_state(monkeypatch):
    def unexpected(*args, **kwargs):
        raise AssertionError('Opening a viewer must not infer a new agent turn')
    monkeypatch.setattr(streamer, '_detect_state', unexpected)
    result, _ = _snapshot(monkeypatch)
    assert result


def test_snapshot_preserves_empty_source_rows(monkeypatch):
    from unittest.mock import AsyncMock
    # Final newline is the capture delimiter; the other 39 belong to the grid.
    capture = "prompt" + "\n" * 40
    monkeypatch.setattr(streamer.tmux, 'capture_pane', AsyncMock(return_value=capture))
    result = asyncio.run(streamer._normal_snapshot_body('owned-fixture'))
    assert result.count('\n') == 39
    assert result.startswith('prompt\r\n')

def test_frames_advertise_full_row_protocol(monkeypatch):
    events=[]
    monkeypatch.setattr(streamer, '_broadcast', events.append)
    streamer.broadcast({'type':'screen','id':'fixture','data':'test'})
    assert events[0]['cols'] == 80 and events[0]['rows'] == 40
    assert events[0]['fullRows'] is True


def test_a_viewer_of_the_screen_alone_costs_no_history(monkeypatch):
    """The strip under a conversation: neither turning to the session nor its
    history growing captures what nobody shows."""
    from backend.sessions import store
    fake = _FakeTmux()
    monkeypatch.setattr(streamer, 'tmux', fake)
    monkeypatch.setattr(streamer, '_active_ids', {7: 't-strip'})
    monkeypatch.setattr(streamer, '_screen_only', lambda ws_id, id: ws_id == 7)
    monkeypatch.setitem(store.sessions, 't-strip', SimpleNamespace(
        id='t-strip', session_name='term-t-strip', status='running', process='bash', created_at=1,
        alt_screen=False, ai_state=None, mem_kb=0, display_rows=2))
    assert 'hist-1' not in asyncio.run(streamer.get_snapshot('t-strip', 'term-t-strip', 7))
    assert fake.atomic_calls == 0 and not streamer.shows_history('t-strip')
    # Another browser with the terminal itself open gets the history.
    streamer._active_ids[8] = 't-strip'
    assert streamer.shows_history('t-strip')
    assert 'hist-1' in asyncio.run(streamer.get_snapshot('t-strip', 'term-t-strip', 8))
