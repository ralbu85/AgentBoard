"""A briefing for an assistant outside the app: what each session is doing, its
last request in one line and how the agent's last answer opens and closes.
Read-only, behind a key of its own: never the transcript, never a way to type.
What such an assistant may hand over is in `drop.py`, under another key."""
from __future__ import annotations

import asyncio
import hmac
import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException, Request

from . import antigravity, config, conversations, session_state, task_titles
from .logger import log

KEY_FILE = config.STATE_DIR / '.briefing.key'
REQUEST_LIMIT = 200
REPLY_LIMIT = 800
SPANS = (256 * 1024, 1024 * 1024, conversations.CHUNK)   # how far back a request is looked for


def admit(request: Request, file: Path, header: str):
    """Let in a request that carries the key kept in `file`. Without the file
    (or with a short one) the route isn't there."""
    try:
        expected = file.read_text().strip()
    except OSError:
        expected = ''
    if len(expected) < 32:
        raise HTTPException(404, 'Not Found')
    if not hmac.compare_digest(request.headers.get(header, '').encode(), expected.encode()):
        raise HTTPException(401, 'Unauthorized')


def authorize(request: Request):
    admit(request, KEY_FILE, 'x-briefing-key')


# A net under the two pieces of text that leave, not a promise: what is shaped
# like a credential goes out masked.
MASK = '•••'
NAMED = re.compile(r'(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|authorization)(\s*[:=]\s*)(\S+)')
SPOKEN = re.compile(r'(비밀번호|비번|암호|패스워드|토큰)([은는이가]?\s*[:=]?\s*)([!-~]{6,})')
SHAPED = re.compile(r'\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}'
                    r'|eyJ[\w-]{10,}\.[\w.-]+|Bearer\s+[\w.~+/=-]{16,})')
PRIVATE = re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|\Z)', re.S)
OPAQUE = re.compile(r'(?<![\w-])[\w-]{32,}(?![\w-])', re.A)


def redact(text: str):
    text = PRIVATE.sub(MASK, text)
    text = SHAPED.sub(MASK, text)
    text = NAMED.sub(lambda m: m[1] + m[2] + MASK, text)
    text = SPOKEN.sub(lambda m: m[1] + m[2] + MASK, text)
    # A long run with letters and digits both: a key or a hash, not a word.
    return OPAQUE.sub(lambda m: MASK if re.search(r'\d', m[0]) and re.search(r'[A-Za-z]', m[0]) else m[0], text)


def one_line(text: str, limit: int):
    text = ' '.join(redact(text).split())
    return text if len(text) <= limit else text[:limit].rstrip() + '…'


def ends(text: str, limit: int = REPLY_LIMIT):
    """An answer as the briefing carries it: whole when short, else how it
    opens and the paragraphs it closes with."""
    text = redact(text).strip()
    if len(text) <= limit:
        return text
    parts = [p.strip() for p in re.split(r'\n\s*\n', text) if p.strip()]
    opening = parts[0] if len(parts[0]) <= limit // 3 else parts[0][:limit // 3].rstrip() + '…'
    room, closing = limit - len(opening), []
    for part in reversed(parts[1:]):
        if len(part) > room:
            break
        closing.insert(0, part)
        room -= len(part)
    return opening + '\n(중략)\n' + ('\n\n'.join(closing) or '…' + text[-room:].lstrip())


def _read(path: Path, provider: str, span: int):
    """What a transcript's last `span` bytes show, and whether that is all of it."""
    if provider == 'antigravity':
        return conversations.transcript(path, provider)['entries'], True
    found = []
    with path.open('rb') as stream:
        size = os.fstat(stream.fileno()).st_size
        start = max(0, size - span)
        stream.seek(start)
        if start:
            stream.readline(span)   # the rest of the record `start` fell into
        for offset, item in conversations._records(stream, size):
            found += conversations.entries(item, provider, offset)
    return found, start == 0


def _asked(entry):
    if entry['kind'] == 'command':
        return True
    return entry['kind'] == 'message' and entry.get('role') == 'user' and not entry['text'].lstrip().startswith('[Request interrupted')


def last_turn(path: Path, provider: str):
    """The last request of a transcript, and what the agent said and started after it."""
    for span in SPANS:
        found, whole = _read(path, provider, span)
        at = next((i for i in range(len(found) - 1, -1, -1) if _asked(found[i])), None)
        if at is not None or whole:
            break
    since = found[at + 1:] if at is not None else found
    said = [e for e in since if e['kind'] == 'message' and e.get('role') == 'assistant']
    # A tool run with nothing after it is the one running, or the one waiting to be allowed.
    pending = since[-1] if since and since[-1]['kind'] == 'tool' else None
    return {
        'request': one_line(found[at]['text'], REQUEST_LIMIT) if at is not None else '',
        'request_at': task_titles.timestamp(found[at]['timestamp']) if at is not None else 0,
        'reply': ends(said[-1]['text']) if said else '',
        'reply_at': task_titles.timestamp(said[-1]['timestamp']) if said else 0,
        'pending': one_line(f"{pending['name']}: {pending['summary']}", REQUEST_LIMIT) if pending else '',
    }


_turns: dict[str, tuple[tuple, dict]] = {}


def turn_of(pid: int, cwd: str):
    """The last turn of the agent this pane shows, and which agent it is.
    Only a transcript its own process names; a pane without one has no turn."""
    source = task_titles.exact_source(pid, cwd)
    if not source:
        return {}, ''
    path, provider, _ = source
    try:
        if provider == 'antigravity':
            version = antigravity.version(path)
        else:
            stat = path.stat()
            version = (stat.st_size, stat.st_mtime_ns)
        hit = _turns.get(str(path))
        if not hit or hit[0] != version:
            if len(_turns) > 256:
                _turns.clear()
            hit = _turns[str(path)] = (version, last_turn(path, provider))
        return hit[1], provider
    except (OSError, ValueError, KeyError) as exc:
        log.warning('briefing: a transcript could not be read: %s', type(exc).__name__)
        return {}, provider


CHANGES_FOR = 30.0
_changes: dict[str, tuple[float, int | None]] = {}
_git = asyncio.Semaphore(4)


async def changed_files(cwd: str):
    """How many files of the session's folder differ from the last commit; None outside a repository."""
    hit = _changes.get(cwd)
    if hit and time.monotonic() - hit[0] < CHANGES_FOR:
        return hit[1]
    count = None
    async with _git:
        try:
            proc = await asyncio.create_subprocess_exec(
                'git', '--no-optional-locks', '-C', cwd, 'status', '--porcelain', '--', '.',
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
            try:
                out, _ = await asyncio.wait_for(proc.communicate(), timeout=5)
                if proc.returncode == 0:
                    count = sum(1 for line in out.splitlines() if line.strip())
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
        except OSError as exc:
            log.debug('briefing: git status failed: %s', exc)
    if len(_changes) > 256:
        _changes.clear()
    _changes[cwd] = (time.monotonic(), count)
    return count


def _iso(at: float):
    return datetime.fromtimestamp(at, timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z') if at else None


def _view_key(session: dict):
    # The key the page hides a session under (`completionKey`).
    return json.dumps([session.get('host') or 'local', session.get('sessionName') or session['id'], session.get('cwd') or '~'],
                      ensure_ascii=False, separators=(',', ':'))


def shown(sessions: list[dict]):
    """The sessions the app shows: one put away (숨김, or one that ended) is left out here too."""
    from .routes_session_view import read_state
    try:
        hidden = read_state().get('visibility', {})
    except HTTPException:
        hidden = {}
    return [s for s in sessions if not hidden.get(_view_key(s))]


async def _brief(session: dict, names: dict, changes: dict, now: float):
    from .sessions import store
    cwd = session.get('cwd') or ''
    turn, provider = {}, ''
    live = store.get(session['id']) if not session.get('host') else None
    if live and live.status == 'running' and live.pane_pid:
        turn, provider = await asyncio.to_thread(turn_of, live.pane_pid, cwd)
    if not session.get('online', True):
        state = 'offline'
    elif session.get('status') != 'running':
        state = 'ended'
    else:
        state = session.get('aiState') or 'idle'
    # As the app orders its workspaces: by requests and answers, not by output moving.
    active = max(turn.get('request_at', 0), turn.get('reply_at', 0), session.get('completionAt') or 0) \
        or session.get('lastActivityAt') or 0
    return {
        'id': session['id'],
        'workspace': os.path.basename(cwd.rstrip('/')) or cwd,
        'path': cwd,
        'host': session.get('hostLabel') or session.get('host') or 'local',
        'name': names.get(session['id'], ''),
        'task': session.get('taskTitle') or session.get('autoTitle') or '',
        'agent': provider,
        'state': state,
        'unread': bool(session.get('completionUnread')),
        'last_request': turn.get('request', ''),
        'last_request_at': _iso(turn.get('request_at', 0)),
        'last_reply': turn.get('reply', ''),
        'last_reply_at': _iso(turn.get('reply_at', 0)),
        'pending_tool': turn.get('pending', ''),
        'changed_files': changes.get(cwd) if live else None,
        'active_at': _iso(active),
        'minutes_ago': int((now - active) // 60) if active else None,
    }


async def collect(workspace: str | None = None, hours: int | None = None):
    from .sessions import store
    from .agents import registry
    try:
        sessions = session_state.snapshot()['sessions']
    except (OSError, ValueError):
        sessions = session_state.sessions()
    listed = shown(sessions)
    put_away = len(sessions) - len(listed)
    if workspace:
        listed = [s for s in listed if workspace.casefold() in (s.get('cwd') or '').casefold()]
    now = time.time()
    names = {**store.titles, **registry.mirror_titles()}
    # One `git status` per folder, however many sessions work in it.
    folders = sorted({s['cwd'] for s in listed if s.get('cwd') and not s.get('host')})
    changes = dict(zip(folders, await asyncio.gather(*(changed_files(folder) for folder in folders))))
    briefs = await asyncio.gather(*(_brief(s, names, changes, now) for s in listed))
    counts = {'sessions': len(briefs), **{state: sum(b['state'] == state for b in briefs) for state in ('working', 'waiting')},
              'unread': sum(b['unread'] for b in briefs)}
    if hours:
        briefs = [b for b in briefs if b['state'] in ('working', 'waiting') or b['unread']
                  or b['minutes_ago'] is not None and b['minutes_ago'] < hours * 60]
    briefs.sort(key=lambda b: b['minutes_ago'] if b['minutes_ago'] is not None else float('inf'))
    return {'generated_at': _iso(now), 'counts': counts, 'hidden': put_away, 'sessions': briefs}
