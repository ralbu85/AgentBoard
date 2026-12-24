"""Passive, bounded task-label reader. No model calls or terminal input.

Only an exact process-to-transcript binding is eligible (open descriptor, or
Claude's PID registry with matching kernel start time). Ambiguous/unavailable
ownership uses the native title. Reads are incremental, outside the event loop.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
import sqlite3
import time

from . import antigravity, conversations
from .progress import Turns
from .session_activity import request_hash

MAX_READ = 256 * 1024
PROC = Path('/proc')


def task_label(text):
    first = next((line.strip() for line in text.splitlines() if line.strip()), '')
    first = first.removeprefix('**').removesuffix('**')
    match = re.fullmatch(r'작업:\s*(.{2,60})', first)
    if not match or any(ord(c) < 32 or ord(c) == 127 for c in first):
        return ''
    return match[1].strip()


def timestamp(value):
    try:
        date = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return date.timestamp() if date.tzinfo else 0
    except (ValueError, TypeError, OverflowError):
        return 0


def message(item, provider):
    if not isinstance(item, dict):
        return None
    if provider == 'codex':
        body = item.get('payload', {})
        if (item.get('type') != 'response_item' or not isinstance(body, dict)
                or body.get('type') != 'message' or body.get('channel') in ('analysis', 'summary')):
            return None
    else:
        if item.get('type') not in ('user', 'assistant') or item.get('isSidechain'):
            return None
        body = item.get('message', {})
    if not isinstance(body, dict) or body.get('role') not in ('user', 'assistant'):
        return None
    content = body.get('content', [])
    if isinstance(content, list):
        # Tool results, thinking and structured blocks must never name a task.
        content = '\n'.join(p['text'] for p in content if isinstance(p, dict)
                            and p.get('type') in ('text', 'input_text', 'output_text')
                            and isinstance(p.get('text'), str))
    if not isinstance(content, str) or not content.strip():
        return None
    return body['role'], content, timestamp(item.get('timestamp'))


def nearest_agents(root_pid):
    """Walk this pane's descendants only; never traverse unrelated sessions."""
    level, seen = [root_pid], set()
    while level and len(seen) < 256:
        children, agents = [], []
        for pid in level:
            if pid in seen:
                continue
            seen.add(pid)
            process = PROC / str(pid)
            try:
                provider = conversations.provider_of((process/'cmdline').read_bytes().split(b'\0')[0].decode(errors='replace'))
                if provider:
                    generation = (process/'stat').read_text().rsplit(')', 1)[1].split()[19]
                    agents.append((process, provider, f'{pid}:{generation}'))
                else:
                    for task in (process/'task').iterdir():
                        children.extend(int(n) for n in (task/'children').read_text().split())
            except (OSError, ValueError, IndexError):
                continue
        if agents:
            return agents
        level = children
    return []


def _stat(pid):
    """state, ppid, pgrp, session, tty, tpgid, ... of a process."""
    return (PROC/str(pid)/'stat').read_text().rsplit(')', 1)[1].split()


def foreground(agents, root_pid):
    """Of several agents under the pane's shell, the ones in the terminal's
    foreground job: what the pane shows. The others were suspended (Ctrl+Z)
    or run in the background, and write to a conversation nobody sees."""
    try:
        front = int(_stat(root_pid)[5])
    except (OSError, ValueError, IndexError):
        return agents

    def shown(pid):
        for _ in range(64):
            fields = _stat(pid)
            if int(fields[2]) == front:
                return True
            if pid == root_pid or int(fields[1]) <= 1:
                return False
            pid = int(fields[1])
        return False

    found = []
    for agent in agents:
        try:
            if shown(int(agent[0].name)):
                found.append(agent)
        except (OSError, ValueError, IndexError):
            continue
    return found


def exact_source(pid, cwd):
    agents = nearest_agents(pid)
    if len(agents) > 1:
        agents = foreground(agents, pid)
    # A parent shell concurrently running multiple agents has no unique owner.
    if len(agents) != 1:
        return None
    process, provider, generation = agents[0]
    root = conversations.ROOTS[provider].resolve()
    paths = set()
    expected_id = None
    # agy keeps a presence lock open for the conversation on screen only.
    if provider == 'antigravity':
        try:
            conversation = antigravity.current(process, (root.parent/'presence').resolve())
        except OSError:
            return None
        if not conversation or not conversations.UUID.fullmatch(conversation):
            return None
        path = root/f'{conversation}.db'
        if path.is_symlink() or not path.is_file():
            return None
        paths.add(path)
        expected_id = conversation
    else:
        try:
            for fd in (process/'fd').iterdir():
                try:
                    path = fd.readlink()
                    if (path.suffix == '.jsonl' and path.is_absolute() and 'subagents' not in path.parts
                            and not path.is_symlink() and path.resolve().is_relative_to(root)):
                        paths.add(path.resolve())
                except OSError:
                    continue
        except OSError:
            return None
    # Claude closes its log between writes. Its per-PID registry is exact
    # evidence only when procStart matches the currently running process.
    # A stale PID file from an earlier incarnation is never accepted.
    if not paths and provider == 'claude':
        registry = root.parent/'sessions'/f'{process.name}.json'
        try:
            if registry.is_symlink() or registry.stat().st_size > 16384:
                return None
            record = json.loads(registry.read_text())
            conversation = record.get('sessionId', '')
            if (str(record.get('pid')) != process.name
                    or str(record.get('procStart')) != generation.split(':', 1)[1]
                    or not isinstance(conversation, str) or not conversations.UUID.fullmatch(conversation)
                    or os.path.realpath(record.get('cwd', '')) != os.path.realpath(cwd)):
                return None
            for path in root.glob(f'*/{conversation}.jsonl'):
                if not path.is_symlink() and path.resolve().is_relative_to(root):
                    paths.add(path.resolve())
            expected_id = conversation
        except (OSError, ValueError, TypeError, AttributeError):
            return None
    # Multiple log descriptors are ambiguous even if only one has matching cwd.
    if len(paths) != 1:
        return None
    path = paths.pop()
    meta = conversations.metadata(path, provider)
    if (not meta or meta['cwd'] != os.path.realpath(cwd)
            or expected_id is not None and meta['id'] != expected_id):
        return None
    return path, provider, generation


@dataclass
class Cursor:
    inode: tuple
    offset: int
    user_at: float = 0
    fingerprint: str = ''
    skipping: bool = False


class Reader:
    def __init__(self):
        self.started_at = time.time()
        self.cursors = {}
        self.sources = {}         # session -> the conversation it was last seen with
        self.conversations = []   # those new since the last look, for the session to keep
        self.turns = Turns()
        self.now = {}             # session -> what agy calls it, and what its agent is doing

    def read(self, key, path, provider):
        with path.open('rb') as stream:
            stat = os.fstat(stream.fileno())
            inode = (stat.st_dev, stat.st_ino)
            cursor = self.cursors.get(key)
            if not cursor or cursor.inode != inode or cursor.offset > stat.st_size:
                start = max(0, stat.st_size - MAX_READ)
                cursor = Cursor(inode, start, skipping=bool(start))
                self.cursors[key] = cursor
            stream.seek(cursor.offset)
            data = stream.read(MAX_READ)
        result = None
        for line in data.splitlines(keepends=True):
            if not line.endswith(b'\n'):
                if cursor.skipping or len(line) == MAX_READ:
                    cursor.offset += len(line)
                    cursor.skipping = True
                break  # retry incomplete JSONL append without losing bytes
            cursor.offset += len(line)
            if cursor.skipping:
                cursor.skipping = False
                continue
            try:
                row = message(json.loads(line), provider)
            except (ValueError, UnicodeDecodeError):
                continue
            if not row:
                continue
            role, text, at = row
            if role == 'user':
                cursor.user_at, cursor.fingerprint = at, request_hash(text)
                # A later user message in the same batch invalidates an earlier
                # candidate; wait for that user's own assistant response.
                result = None
            elif (at >= self.started_at and cursor.user_at >= self.started_at
                  and at >= cursor.user_at and cursor.fingerprint):
                title = task_label(text)
                if title:
                    result = {'title': title, 'at': at, 'userAt': cursor.user_at,
                              'requestHash': cursor.fingerprint}
        return result

    def look(self, source):
        """What its agent calls the conversation where the terminal doesn't say, and its last turn."""
        if not source:
            return '', {}
        path, provider, _ = source
        return (antigravity.title(path) or '새 대화' if provider == 'antigravity' else ''), self.turns.read(path, provider)

    def collect(self, sessions):
        updates, active, paths, self.now = [], set(), set(), {}
        for sid, pid, cwd, created_at in sessions:
            try:
                source = exact_source(pid, cwd)
                self.now[sid, created_at] = self.look(source)
                if source:
                    paths.add(str(source[0]))
                if source and self.sources.get((sid, created_at)) != source:
                    self.sources[sid, created_at] = source
                    self.conversations.append((sid, pid, created_at, source))
                # Antigravity isn't asked for a task label; its steps aren't JSONL.
                if not source or source[1] == 'antigravity':
                    continue
                path, provider, generation = source
                key = (sid, created_at, generation, str(path))
                active.add(key)
                summary = self.read(key, path, provider)
                if summary and exact_source(pid, cwd) == source:
                    updates.append((sid, pid, created_at, summary))
            except (OSError, ValueError, sqlite3.Error):
                continue  # process/file races are normal; what was last seen remains
        self.turns.keep(paths)
        self.cursors = {key: value for key, value in self.cursors.items() if key in active}
        here = {(sid, created_at) for sid, _, _, created_at in sessions}
        self.sources = {key: value for key, value in self.sources.items() if key in here}
        return updates


async def poll():
    from .sessions import store
    from .streamer import broadcast
    from .logger import log
    from .ended import describe
    reader = Reader()
    while True:
        sources = [(s.id, s.pane_pid, s.cwd, s.created_at) for s in store.all()
                   if s.status == 'running' and s.pane_pid and s.created_at]
        try:
            updates = await asyncio.to_thread(reader.collect, sources)
            seen, reader.conversations = reader.conversations, []
            for sid, pid, created_at, source in seen:
                current = store.get(sid)
                if current and (current.pane_pid, current.created_at) == (pid, created_at):
                    current.conversation = await asyncio.to_thread(describe, source) or current.conversation
            moved = {}
            for (sid, created_at), (title, progress) in reader.now.items():
                current = store.get(sid)
                if not current or current.created_at != created_at:
                    continue
                if progress != current.progress:
                    current.progress = moved[sid] = progress
                if title != current.agent_title:
                    current.agent_title = title
                    broadcast(current.info())
            if moved:
                broadcast({'type': 'progress', 'progress': moved})
            for sid, pid, created_at, summary in updates:
                current = store.get(sid)
                if current and (current.pane_pid, current.created_at) == (pid, created_at):
                    current.task_summary = summary
                    broadcast({'type': 'task-summary', 'id': sid, 'taskSummary': summary})
        except Exception:
            log.warning('Task title observation failed; retaining native titles', exc_info=True)
        await asyncio.sleep(3)
