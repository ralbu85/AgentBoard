"""Antigravity's (`agy`) own conversation files, read without its server.

`agy` keeps each conversation in `~/.gemini/antigravity-cli/conversations/<id>.db`:
SQLite, one row per step, each step a protobuf message. Its schema isn't
published. The fields read here were matched on Antigravity CLI 1.5.23 against
a conversation whose content was known. A field that is missing or changed
reads as empty, never as some other field's text.
"""
from __future__ import annotations

import os
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlparse

CONVERSATIONS = Path.home() / '.gemini/antigravity-cli/conversations'
USER, RESPONSE, TOOL, COMPACT = 14, 15, 132, 23
# A step is written again while its tool runs (2) or its answer streams (8).
# Done (3), failed (6) and cancelled (7) don't change again.
FINAL = {3, 6, 7}
EXIT = re.compile(r'^Command exited with code (-?\d+)', re.M)


def _varint(data: bytes, i: int):
    value = shift = 0
    while True:
        byte = data[i]
        i += 1
        value |= (byte & 0x7f) << shift
        shift += 7
        if byte < 0x80:
            return value, i


def fields(data: bytes):
    """(number, value) of one message's own fields; a nested message stays bytes."""
    i, size = 0, len(data)
    while i < size:
        key, i = _varint(data, i)
        wire = key & 7
        if wire == 0:
            value, i = _varint(data, i)
        elif wire == 2:
            length, i = _varint(data, i)
            value, i = data[i:i + length], i + length
        elif wire in (1, 5):
            value, i = data[i:i + (8 if wire == 1 else 4)], i + (8 if wire == 1 else 4)
        else:
            raise ValueError('unknown wire type')
        if i > size:
            raise ValueError('truncated field')
        yield key >> 3, value


def field(data, *path):
    """The first value at a path of field numbers, or None."""
    for number in path:
        if not isinstance(data, bytes):
            return None
        data = next((value for key, value in fields(data) if key == number), None)
    return data


def repeated(data, number):
    return [value for key, value in fields(data) if key == number] if isinstance(data, bytes) else []


def text(value):
    return value.decode('utf-8', errors='replace') if isinstance(value, bytes) else ''


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ') if isinstance(seconds, int) and seconds > 0 else ''


def connect(path: Path):
    # Read-only: agy writes the file while it is read (WAL).
    return closing(sqlite3.connect(f'{path.as_uri()}?mode=ro', uri=True, timeout=1))


def metadata(path: Path):
    """The conversation's id, its workspace folder and when it started."""
    try:
        with connect(path) as db:
            row = db.execute('select cascade_id from trajectory_meta limit 1').fetchone()
            blob = db.execute('select data from trajectory_metadata_blob limit 1').fetchone()
        workspace = urlparse(text(field(blob[0], 1, 1)) or text(field(blob[0], 7)))
        started = field(blob[0], 2, 1)
    except (sqlite3.Error, ValueError, IndexError, TypeError):
        return None
    if not row or row[0] != path.stem or workspace.scheme != 'file' or not workspace.path:
        return None
    return {'id': row[0], 'cwd': os.path.realpath(unquote(workspace.path)), 'timestamp': iso(started)}


def current(process: Path, presence: Path):
    """The conversation a running agy shows. It holds a lock in `presence/` for
    that conversation only, and moves it to the new one on /clear."""
    found = set()
    for fd in (process/'fd').iterdir():
        try:
            target = Path(os.readlink(fd))
        except OSError:
            continue
        if target.parent == presence and target.suffix == '.lock':
            found.add(target.stem)
    return found.pop() if len(found) == 1 else None


_titles: tuple[tuple, dict[str, str]] = ((), {})


def title(path: Path):
    """What agy calls the conversation, in its own list of them; '' until it has a name."""
    global _titles
    summaries = path.parent.parent / 'conversation_summaries.db'
    now = (str(summaries), *version(summaries))
    if _titles[0] != now:
        try:
            with connect(summaries) as db:
                _titles = now, dict(db.execute("select conversation_id, title from conversation_summaries where title != ''"))
        except sqlite3.Error:   # not there, or being written: what it was called a moment ago
            return _titles[1].get(path.stem, '') if _titles[0][:1] == now[:1] else ''
    return _titles[1].get(path.stem, '')


def version(path: Path):
    """Bytes on disk and the latest write, the log included."""
    size = latest = 0
    for part in (path, path.with_name(path.name + '-wal')):
        try:
            stat = part.stat()
        except OSError:
            continue
        size, latest = size + stat.st_size, max(latest, stat.st_mtime_ns)
    return size, latest


def _call(data):
    return {'id': text(field(data, 1)), 'name': text(field(data, 2)), 'args': text(field(data, 3))}


def step(idx: int, kind: int, status: int, payload: bytes):
    """What one step says, as plain values. Reasoning (the response's field 3)
    is never read. One whose bytes can't be followed says nothing more."""
    out = {'idx': idx, 'kind': kind, 'final': status in FINAL, 'timestamp': ''}
    if kind == TOOL:
        out |= {'call': _call(None), 'output': '', 'error': status in (6, 7)}
    try:
        out['timestamp'] = iso(field(payload, 5, 1, 1))
        if kind == USER:
            out['text'] = text(field(payload, 19, 2))
        elif kind == RESPONSE:
            body = field(payload, 20)
            out['text'] = text(field(body, 8)) or text(field(body, 1))
            out['calls'] = [_call(call) for call in repeated(body, 7)]
        elif kind == TOOL:
            out['call'] = _call(field(payload, 5, 4))
            output = text(field(payload, 140, 2, 1)) or text(field(payload, 31, 3)) or text(field(payload, 31, 2))
            out['output'] = output.replace('\r\n', '\n')
            # A command that exits non-zero is still a finished step.
            code = EXIT.search(output[:400])
            out['error'] |= bool(code and code[1] != '0')
    except (ValueError, IndexError):
        pass
    return out


SELECT = 'select idx, step_type, status, step_payload from steps'


def steps(path: Path, start: int | None = None, below: int | None = None, count: int = 200):
    """`count` steps from `start` on, or the last `count` below `below`, and the
    conversation's last step number."""
    with connect(path) as db:
        if start is not None:
            rows = db.execute(SELECT + ' where idx >= ? order by idx limit ?', (start, count)).fetchall()
        else:
            rows = db.execute(SELECT + ' where idx < ? order by idx desc limit ?',
                              (below if below is not None else 1 << 62, count)).fetchall()[::-1]
        last = db.execute('select max(idx) from steps').fetchone()[0]
    return [step(*row) for row in rows if isinstance(row[3], bytes)], last
