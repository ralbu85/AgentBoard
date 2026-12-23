"""Ending a session, and the list its conversation can be opened from again.

An agent writes its conversation to a file as it goes, so ending a session loses
none of it: a new session that resumes that conversation goes on from there. What
is kept here is which conversation it was, where, and how its agent was started."""
from __future__ import annotations

import asyncio
import json
import os
import re
import shlex
import time
import uuid
from pathlib import Path

from . import config, conversations, task_titles
from .logger import log

FILE = config.STATE_DIR / '.ended-sessions.json'
KEEP = 200
RESUME = {'claude': ('claude', '--resume'), 'codex': ('codex', 'resume'), 'antigravity': ('agy', '--conversation')}
# How an agent was started that it should be started with again. The rest was for
# that start only: a first prompt, the conversation it opened, a printed answer.
ALONE = {'--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--yolo', '--full-auto',
         '--dangerously-bypass-approvals-and-sandbox', '--search', '--oss'}
VALUED = {'--model', '-m', '--effort', '--permission-mode', '--mode', '--agent', '--add-dir', '--sandbox', '-s',
          '--ask-for-approval', '-a', '--profile'}


def options(args: list[str]) -> list[str]:
    kept, rest = [], iter(args)
    for arg in rest:
        if arg == '--':
            break
        if arg in ALONE or '=' in arg and arg.split('=', 1)[0] in VALUED:
            kept.append(arg)
        elif arg in VALUED:
            value = next(rest, '')
            if value and not value.startswith('-'):
                kept += [arg, value]
    return kept


def describe(source) -> dict | None:
    """What it takes to open this conversation again (a source of `task_titles.exact_source`)."""
    path, provider, generation = source
    if provider == 'codex':
        identity = (conversations.metadata(path, provider) or {}).get('id', '')
    else:
        identity = path.stem
    if not conversations.UUID.fullmatch(identity):
        return None
    try:
        args = (task_titles.PROC / generation.split(':', 1)[0] / 'cmdline').read_bytes().split(b'\0')
    except OSError:
        args = []
    return {'agent': provider, 'conversation': identity, 'path': str(path),
            'options': options([arg.decode(errors='replace') for arg in args[1:] if arg])}


SHELLS = {'bash', 'zsh', 'sh', 'dash', 'fish'}


def _children(pid) -> list[int]:
    try:
        return [int(n) for task in (task_titles.PROC / str(pid) / 'task').iterdir() for n in (task / 'children').read_text().split()]
    except (OSError, ValueError):
        return []


def _args(pid) -> list[str]:
    try:
        return [arg.decode(errors='replace') for arg in (task_titles.PROC / str(pid) / 'cmdline').read_bytes().split(b'\0')[:-1]]
    except OSError:
        return []


def _started(pid) -> float:
    try:
        return int(task_titles._stat(pid)[19]) / os.sysconf('SC_CLK_TCK')
    except (OSError, ValueError, IndexError):
        return 0


def _command(args: list[str]) -> str:
    text = args[2] if len(args) > 2 and args[1].startswith('-') else ' '.join(args)
    ran = re.search(r"\beval '(.*?)' *(?:<|&&|$)", text, re.S)   # Claude Code sets its shell up first
    return ' '.join((ran[1].replace('\'"\'"\'', "'") if ran else text).split())[:120]


def job(pid: int, agents) -> str:
    """A command that still runs in the session beside its agent, or without one: a
    training run started in the background stops with the session, and an agent at
    rest looks the same with and without it."""
    running = {int(process.name): provider for process, provider, _ in agents}

    def leads(child):
        return child in running or any(leads(one) for one in _children(child))
    for child in _children(pid):
        if (args := _args(child)) and not leads(child):
            return _command(args)
    for agent, provider in running.items():
        for child in _children(agent):
            args = _args(child)
            if not args:
                continue
            # An agent runs a command through a shell. Its other children are the tool
            # servers it starts with; Claude Code starts those again later on, while a
            # shell of the others may have become the one command it was given.
            if os.path.basename(args[0]) in SHELLS and len(args) > 1 and re.match(r'-\w*c', args[1]):
                return _command(args)
            if provider != 'claude' and not conversations.provider_of(args[0]) and provider not in args[0] \
                    and _started(child) - _started(agent) > 60:
                return _command(args)
    return ''


def _look(session):
    """The agent that runs in the session (or none), its conversation if it can be
    told, and a command that runs besides."""
    pid = getattr(session, 'pane_pid', 0)
    if not pid:
        return False, None, ''
    source, agents = task_titles.exact_source(pid, session.cwd), task_titles.nearest_agents(pid)
    return bool(source or agents), describe(source) if source else None, job(pid, agents)


async def asks(session) -> dict:
    """Why ending this session should be asked about first; nothing for an agent at
    rest, whose conversation opens again."""
    if session.status != 'running':
        return {'asks': [], 'job': ''}
    agent, conversation, command = await asyncio.to_thread(_look, session)
    why = [session.ai_state] if session.ai_state in ('working', 'waiting') else []
    if command and 'working' not in why:   # at work, that command is the work
        why.append('job')
    return {'asks': why + ([] if conversation else ['lost'] if agent else ['terminal']), 'job': command}


async def conversation_of(session) -> dict | None:
    """The conversation on screen, or the last one there was before its agent left."""
    if getattr(session, 'status', '') == 'running':
        _, now, _ = await asyncio.to_thread(_look, session)
        if now:
            return now
    return getattr(session, 'conversation', None)


def _read() -> list[dict]:
    if not FILE.exists():
        return []
    try:
        data = json.loads(FILE.read_text())
        if not isinstance(data, list):
            raise ValueError('not a list')
        return data
    except (OSError, ValueError) as error:
        # Kept aside: the next write would replace what can still be read by hand.
        log.warning('ended sessions unreadable, moved aside: %s', error)
        try:
            FILE.rename(FILE.with_name(f'{FILE.name}.corrupt-{int(time.time())}'))
        except OSError as failed:
            log.warning('ended sessions could not be moved aside: %s', failed)
        return []


def _write(records: list[dict]):
    temporary = FILE.with_name(FILE.name + '.tmp')
    temporary.write_text(json.dumps(records[:KEEP], ensure_ascii=False))
    os.replace(temporary, FILE)


def let_go(store, broadcast, session, conversation: dict | None) -> dict | None:
    """Take an ended session out of the app, its conversation into the list."""
    record = None
    if conversation:
        title = (store.titles.get(session.id) or (session.task_summary or {}).get('title') or session.auto_title
                 or os.path.basename(session.cwd))
        record = {**conversation, 'id': uuid.uuid4().hex, 'title': title[:200], 'cwd': session.cwd, 'endedAt': int(time.time())}
        try:
            _write([record] + [old for old in _read() if old.get('conversation') != record['conversation']])
        except OSError as error:   # a full disk: the session has ended all the same
            log.warning('ended session %s not kept in the list: %s', session.id, error)
            record = None
    store.remove(session.id)
    broadcast({'type': 'removed', 'id': session.id})
    return record


def _live(store) -> dict[str, str]:
    """The conversations open in sessions now, and the session of each."""
    return {session.conversation['conversation']: session.id for session in store.all()
            if session.status == 'running' and session.conversation}


CLAUDE_SETTINGS = Path.home() / '.claude/settings.json'


def _until(record: dict) -> int | None:
    """When Claude Code will delete a conversation left alone: `cleanupPeriodDays`
    (30 unless set) after its file last changed. A running one keeps its file fresh."""
    if record.get('agent') != 'claude':
        return None
    try:
        days = json.loads(CLAUDE_SETTINGS.read_text()).get('cleanupPeriodDays', 30)
    except (OSError, ValueError, AttributeError):
        days = 30
    return int(os.path.getmtime(record['path']) + (days if isinstance(days, (int, float)) else 30) * 86400)


def listing(store) -> list[dict]:
    """The newest first; without those open again elsewhere or whose file the agent has cleaned up."""
    live = _live(store)
    return [{**{key: record.get(key) for key in ('id', 'title', 'cwd', 'agent', 'endedAt')}, 'until': _until(record)} for record in _read()
            if record.get('conversation') not in live and Path(record.get('path', '')).is_file()]


class Gone(Exception):
    """Why an ended session can't be opened again, in the reader's words."""


_opening = asyncio.Lock()


async def reopen(store, spawn, identity: str) -> str:
    """Start a session that goes on with an ended one's conversation; its id."""
    async with _opening:   # a second click would open the same conversation twice
        record = next((one for one in _read() if one.get('id') == identity), None)
        if not record or record.get('agent') not in RESUME:
            raise Gone('종료한 세션 목록에 없습니다. 목록을 새로 열어 주세요.')
        if already := _live(store).get(record['conversation']):
            return already
        if not Path(record['path']).is_file():
            raise Gone('대화 기록 파일이 지워져 이어서 열 수 없습니다.')
        if not os.path.isdir(record['cwd']):
            raise Gone('작업 폴더가 없어져 이어서 열 수 없습니다.')
        # The shell stays when the agent leaves, as in a session where it was typed.
        command = shlex.join([*RESUME[record['agent']], record['conversation'], *record['options']]) + '; exec bash'
        new = await spawn({'type': 'spawn', 'cwd': record['cwd'], 'cmd': command})
        if not new:
            raise Gone('세션을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.')
        session = store.get(new)
        session.conversation = {key: record[key] for key in ('agent', 'conversation', 'path', 'options')}
        store.set_title(new, record['title'])
        _write([one for one in _read() if one.get('id') != identity])
        return new
