from __future__ import annotations

import asyncio
import json
import os
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional

from . import config, tmux
from .logger import log
from .terminal_geometry import viewports

# Initial source grid. One desktop viewport may control columns; rows stay fixed.
CANONICAL_COLS = 80
CANONICAL_ROWS = 40

@dataclass
class Session:
    id: str
    session_name: str
    cwd: str
    cmd: str
    status: str = "running"      # running | stopped | completed
    ai_state: str | None = None  # idle | working | waiting
    auto_title: str = ""
    pane_pid: int = 0
    task_summary: dict = field(default_factory=dict)
    conversation: dict | None = None   # its agent's conversation, as last seen (ended.describe)
    completion_id: str = ""
    submission_id: str = ""
    last_activity_at: float = 0
    process: str = ""
    created_at: int = 0
    mem_kb: int = 0
    alt_screen: bool = False   # full-screen app active → no scrollback
    cols: int = CANONICAL_COLS
    rows: int = CANONICAL_ROWS
    grid_revision: int = field(default_factory=lambda: time.time_ns() // 1000)
    resizing: bool = False
    geometry_verified: bool = True
    resize_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)
    input_lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)
    display_rows: int = CANONICAL_ROWS
    display_cols: int = CANONICAL_COLS   # authoritative source grid, independent of browser viewport

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "sessionName": self.session_name,
            "cwd": self.cwd,
            "cmd": self.cmd,
            "status": self.status,
            "aiState": self.ai_state,
            "completionId": self.completion_id,
            "lastActivityAt": self.last_activity_at,
            "online": True,
            "process": self.process,
            "autoTitle": self.auto_title,
            "taskSummary": self.task_summary,
            "createdAt": self.created_at,
            "memKB": self.mem_kb,
            "altScreen": self.alt_screen,
        }


class SessionStore:
    def __init__(self):
        self.sessions: dict[str, Session] = {}
        self._next_id = 1
        self._titles: dict[str, str] = {}
        self._title_owners: dict[str, list] = {}
        self._broadcast: Callable | None = None
        self._load_titles()

    def set_broadcast(self, fn: Callable):
        self._broadcast = fn

    def broadcast(self, msg: dict):
        if self._broadcast:
            self._broadcast(msg)

    # ── Titles ──

    def _load_titles(self):
        if not config.TITLES_FILE.exists():
            return
        try:
            data = json.loads(config.TITLES_FILE.read_text())
            if data.get('version') == 2 and isinstance(data.get('titles'), dict):
                self._titles = data['titles']
                self._title_owners = data.get('owners', {})
            else:
                # Preserve legacy labels, but their numeric IDs cannot prove
                # which tmux incarnation they belonged to.
                self._titles = data
        except Exception as e:
            # Don't silently overwrite an unreadable file — a save right after
            # would erase the (likely truncated) JSON for good. Move it aside
            # so the operator can recover anything salvageable, then start fresh.
            backup = config.TITLES_FILE.with_name(
                f"{config.TITLES_FILE.name}.corrupt-{int(time.time())}"
            )
            try:
                config.TITLES_FILE.rename(backup)
                log.warning("titles file unreadable, moved to %s: %s", backup, e)
            except Exception as backup_err:
                log.warning("titles file unreadable AND backup failed: %s / %s", e, backup_err)
            self._titles = {}

    def _save_titles(self):
        # Atomic write: a SIGTERM mid-write used to truncate the file, which
        # then failed to parse on next start and got reset to {}. write to a
        # sibling tmp + os.replace() keeps the original intact until the new
        # contents are fully on disk.
        try:
            tmp = config.TITLES_FILE.with_name(config.TITLES_FILE.name + ".tmp")
            tmp.write_text(json.dumps({'version': 2, 'titles': self._titles, 'owners': self._title_owners}))
            os.replace(tmp, config.TITLES_FILE)
        except Exception as e:
            log.warning("titles file save failed: %s", e)

    def _title_identity(self, session):
        return [session.session_name, session.cwd, session.created_at]

    def set_title(self, id: str, title: str | None):
        session = self.get(id)
        if not session:
            return
        if title:
            self._title_owners[id] = self._title_identity(session)
            self._titles[id] = title
        else:
            self._titles.pop(id, None)
            self._title_owners.pop(id, None)
        self._save_titles()
        self.broadcast({"type": "title", "id": id, "title": title or ""})

    @property
    def titles(self) -> dict:
        return {id: self._titles.get(id, '') if self._title_owners.get(id) == self._title_identity(s) else ''
                for id, s in self.sessions.items()}

    # ── Session CRUD ──

    def get(self, id: str) -> Session | None:
        return self.sessions.get(id)

    def all(self) -> list[Session]:
        return list(self.sessions.values())

    def add(self, session_name: str, cwd: str, cmd: str, status: str = "running") -> Session:
        id_str = str(self._next_id)
        self._next_id += 1
        s = Session(id=id_str, session_name=session_name, cwd=cwd, cmd=cmd, status=status)
        self.sessions[id_str] = s
        return s

    def remove(self, id: str):
        self.sessions.pop(id, None)
        self._titles.pop(id, None)
        self._title_owners.pop(id, None)
        self._save_titles()

    async def spawn(self, cwd: str, cmd: str = "", req_id: str | None = None) -> Session:
        cmd = cmd or config.DEFAULT_COMMAND
        # Canonicalize to the path tmux will later report as pane_current_path
        # (a /proc cwd symlink → realpath). If we stored the raw arg (e.g. "~"),
        # the first poll would rewrite cwd to the resolved path and the session
        # would jump folder-groups — its tab appearing then vanishing.
        cwd = os.path.realpath(os.path.expanduser(cwd or "~"))
        if not os.path.isdir(cwd):
            # Older tmux versions can silently fall back to another directory.
            raise ValueError('작업 폴더가 없거나 폴더가 아닙니다. 폴더를 확인해 주세요.')

        # Reserve the id synchronously (before any await) so concurrent spawns
        # never collide on _next_id or pick the same `term-N` session name.
        # Skip any id already in use (guards against _next_id drift after a
        # restart/recover reusing a live session's number).
        while str(self._next_id) in self.sessions:
            self._next_id += 1
        id_str = str(self._next_id)
        self._next_id += 1
        session_name = f"term-{id_str}"

        # Set once: a running session is never resized (terminal_geometry).
        # Before any desktop has reported, the newest session's width.
        newest = max(self.sessions.values(), key=lambda o: int(o.id) if o.id.isdigit() else -1, default=None)
        cols = viewports.shared_cols or (newest.display_cols if newest else CANONICAL_COLS)
        try:
            await tmux.new_session(session_name, cwd, cmd, cols, CANONICAL_ROWS)
            # A command can exit immediately after successful tmux creation.
            # Verify that a live terminal remains before publishing the tab.
            if not await tmux.is_alive(session_name):
                await asyncio.sleep(1.0)
                if not await tmux.is_alive(session_name):
                    raise RuntimeError(f"tmux session {session_name} failed to start")
            # Same size again; this only pins window-size to manual.
            await tmux.resize_window(session_name, cols, CANONICAL_ROWS)
        except Exception:
            log.exception("spawn failed for %s", session_name)
            raise

        s = Session(id=id_str, session_name=session_name, cwd=cwd, cmd=cmd, display_cols=cols)
        self.sessions[id_str] = s
        msg = {
            "type": "spawned",
            "id": s.id, "cwd": s.cwd, "cmd": s.cmd,
            "status": s.status, "sessionName": s.session_name,
        }
        # Echo the requester's correlation id so the spawning browser can match
        # THIS session (not another concurrent spawn on the same host).
        if req_id:
            msg["reqId"] = req_id
        self.broadcast(msg)
        return s

    async def kill(self, id: str) -> bool:
        s = self.get(id)
        if not s:
            return False
        await tmux.kill_session(s.session_name)
        if await tmux.is_alive(s.session_name):
            return False
        s.status = "stopped"
        s.ai_state = None
        self.broadcast({"type": "status", "id": id, "status": "stopped"})
        return True

    async def reconnect(self, id: str) -> bool:
        s = self.get(id)
        if not s:
            return False
        alive = await tmux.is_alive(s.session_name)
        if alive:
            s.status = "running"
            self.broadcast({"type": "status", "id": id, "status": "running"})
            return True
        return False

    async def recover(self):
        # Apply global defaults (alternate-screen off, history-limit) — new
        # spawns set them too, in tmux.new_session. NOTE: existing panes keep
        # the history-limit they were created with, and a pane already inside
        # an alt-screen stays there until its app exits.
        await tmux.apply_global_options()
        tmux_sessions = await tmux.list_sessions()
        for ts in tmux_sessions:
            name = ts["sessionName"]
            # Recovery must not reflow an already running application's output.
            # Adopt its actual grid instead of briefly forcing every pane to 80.
            actual = await tmux.pane_size(name)
            if name.startswith("term-"):
                try:
                    num = int(name.split("-", 1)[1])
                except (ValueError, IndexError):
                    continue
                if self._next_id <= num:
                    self._next_id = num + 1
                s = self.add(name, ts["cwd"], config.DEFAULT_COMMAND)
                self.sessions.pop(s.id)
                s.id = str(num)
                self.sessions[s.id] = s
            else:
                # Non-term sessions (attached externally)
                s = self.add(name, ts["cwd"], name)
                s.cmd = name
            s.created_at = int(ts.get('createdAt') or 0)
            if actual and 30 <= actual[0] <= 240 and 1 <= actual[1] <= 200:
                s.display_cols, s.display_rows = actual
            else:
                # Never send a frame with guessed dimensions after a read failure.
                s.geometry_verified = False


store = SessionStore()
