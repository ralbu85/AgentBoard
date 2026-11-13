"""Who views which session, and the width new sessions start at.

A running session is never resized. On a resize Claude Code clears the screen
and draws the end of the conversation again, leaving a cut-off copy above it,
and tmux re-wraps every row printed wider than the new width; the tables in
history come out split, overlapped or without their right edge, and no display
can undo that. Each viewer instead fits the width the session started at: a
desktop pane scales it or re-wraps it, a phone re-wraps it.
"""
from __future__ import annotations
import time

LEASE_SECONDS = 15

class Viewports:
    def __init__(self):
        self.requests: dict[str, dict[int, float]] = {}
        self.shared_cols: int | None = None

    def viewers(self, sid: str) -> dict[int, float]:
        now = time.monotonic()
        current = {client: at for client, at in self.requests.get(sid, {}).items() if now-at<LEASE_SECONDS}
        if current:
            self.requests[sid] = current
        else:
            self.requests.pop(sid, None)
        return current

    def update(self, sid: str, client: int):
        current = self.viewers(sid)
        current[client] = time.monotonic()
        self.requests[sid] = current

    def release(self, client: int, sid: str | None = None):
        for key in [sid] if sid else list(self.requests):
            self.requests.get(key, {}).pop(client, None)
            self.viewers(key)

    def sessions(self) -> set[str]:
        return {sid for sid in list(self.requests) if self.viewers(sid)}

    def set_shared_width(self, cols: int, claim: bool = False):
        """The width of the desktop window in use, for sessions started from now on."""
        if claim or self.shared_cols is None:
            self.shared_cols = cols

viewports = Viewports()


class FrameText(str):
    """ANSI text with optional source soft-wrap boundaries (JSON remains text)."""
    def __new__(cls, text, wrapped_rows=None):
        value = super().__new__(cls, text)
        value.wrapped_rows = wrapped_rows
        return value


def frame_meta(session=None, data=None):
    meta = {'cols': getattr(session, 'display_cols', 80), 'rows': getattr(session, 'display_rows', 40),
            'fullRows': True, 'dynamicWidth': True, 'gridVersion': getattr(session, 'grid_revision', 0)}
    if getattr(data, 'wrapped_rows', None) is not None:
        meta['wrappedRows'] = data.wrapped_rows
    return meta


def stable(session, revision):
    return (not getattr(session, 'resizing', False)
            and getattr(session, 'geometry_verified', True)
            and getattr(session, 'grid_revision', 0) == revision)
