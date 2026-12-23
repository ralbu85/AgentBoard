import asyncio
import json
import re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import ended, routes_ended, routes_session, sessions, streamer, task_titles, tmux
from backend.auth import verify
from backend.sessions import Session, SessionStore

ID = '11111111-2222-4333-8444-555555555555'


@pytest.fixture
def app(tmp_path, monkeypatch):
    """A store with one Claude session whose conversation is a file here, and no tmux."""
    monkeypatch.setattr(ended, 'FILE', tmp_path / 'ended.json')
    monkeypatch.setattr(sessions.config, 'TITLES_FILE', tmp_path / 'titles.json')
    work = tmp_path / 'work'; work.mkdir()
    log = tmp_path / f'{ID}.jsonl'; log.write_text('{}\n')
    proc = tmp_path / 'proc'; (proc / '70').mkdir(parents=True)
    (proc / '70/cmdline').write_bytes(b'\0'.join([b'claude', b'--resume', b'old', b'--dangerously-skip-permissions', b'--model', b'opus', b'first prompt', b'']))
    monkeypatch.setattr(task_titles, 'PROC', proc)
    here = SimpleNamespace(source=(log, 'claude', '70:1'), agents=[(proc / '70', 'claude', '70:1')], proc=proc, alive=set(), events=[], work=work, log=log)
    monkeypatch.setattr(task_titles, 'exact_source', lambda pid, cwd: here.source)
    monkeypatch.setattr(task_titles, 'nearest_agents', lambda pid: here.agents)
    store = SessionStore(); store.set_broadcast(here.events.append)
    session = Session(id='1', session_name='term-1', cwd=str(work), cmd='bash', pane_pid=7, created_at=5, ai_state='idle', auto_title='표 정리')
    store.sessions['1'] = session; here.alive.add('term-1'); here.store, here.session = store, session
    monkeypatch.setattr(sessions.tmux, 'kill_session', AsyncMock(side_effect=here.alive.discard))
    monkeypatch.setattr(sessions.tmux, 'is_alive', AsyncMock(side_effect=lambda name: name in here.alive))
    monkeypatch.setattr(sessions.tmux, 'resize_window', AsyncMock())
    monkeypatch.setattr(streamer, 'stop_stream', AsyncMock()); monkeypatch.setattr(streamer, 'start_stream', AsyncMock())
    monkeypatch.setattr(streamer, 'broadcast', here.events.append)
    monkeypatch.setattr(ended, 'CLAUDE_SETTINGS', tmp_path / 'none.json')
    here.started = []

    async def new_session(name, cwd, cmd, *size):
        here.started.append((cwd, cmd)); here.alive.add(name)
    monkeypatch.setattr(sessions.tmux, 'new_session', new_session)
    monkeypatch.setattr(routes_session, 'store', store); monkeypatch.setattr(routes_ended, 'store', store)
    api = FastAPI(); api.include_router(routes_session.router); api.include_router(routes_ended.router)
    here.client = TestClient(api); here.api = api
    api.dependency_overrides[verify] = lambda: True
    return here


def test_ending_takes_the_session_out_and_its_conversation_opens_again(app):
    done = app.client.post('/api/kill', json={'id': '1', 'sure': False}).json()
    assert done['ok'] and done['ended']['title'] == '표 정리' and not app.store.sessions
    assert app.events[-1] == {'type': 'removed', 'id': '1'}
    [record] = app.client.get('/api/ended').json()['sessions']
    assert record == {'id': done['ended']['id'], 'title': '표 정리', 'cwd': str(app.work), 'agent': 'claude', 'endedAt': record['endedAt'], 'until': record['until']}
    assert record['until'] == int(app.log.stat().st_mtime) + 30 * 86400
    opened = app.client.post('/api/ended/open', json={'id': record['id']}).json()
    assert app.started == [(str(app.work), f'claude --resume {ID} --dangerously-skip-permissions --model opus; exec bash')]
    assert app.store.titles == {opened['id']: '표 정리'}
    assert app.client.get('/api/ended').json() == {'sessions': []}
    assert app.client.post('/api/ended/open', json={'id': record['id']}).status_code == 409


def test_what_would_be_lost_is_asked_about_first(app):
    ask = lambda: app.client.post('/api/kill', json={'id': '1', 'sure': False}).json()
    app.session.ai_state = 'working'
    assert ask() == {'asks': ['working'], 'job': ''}
    app.source = None
    assert ask() == {'asks': ['working', 'lost'], 'job': ''}
    app.session.ai_state = 'idle'; app.agents = []
    assert ask() == {'asks': ['terminal'], 'job': ''}
    assert app.session.status == 'running' and 'term-1' in app.alive
    assert app.client.post('/api/kill', json={'id': '1'}).json() == {'ok': True, 'ended': None}
    assert ended.listing(app.store) == []


def test_a_session_that_would_not_end_stays(app, monkeypatch):
    monkeypatch.setattr(sessions.tmux, 'kill_session', AsyncMock())
    assert app.client.post('/api/kill', json={'id': '1'}).json() == {'ok': False, 'ended': None}
    assert '1' in app.store.sessions and not ended._read()


def test_a_shell_left_by_hand_goes_too_but_not_on_one_failed_look(app, monkeypatch):
    app.session.conversation = ended.describe(app.source)
    rounds = []

    async def sleep(_):
        rounds.append(1)
        if len(rounds) == 3: app.alive.clear()   # `exit`, after one look that found nothing
        if len(rounds) > 5: raise asyncio.CancelledError
    monkeypatch.setattr(streamer.asyncio, 'sleep', sleep)
    monkeypatch.setattr(streamer.tmux, 'list_sessions', AsyncMock(return_value=[]))
    monkeypatch.setattr(sessions, 'store', app.store)
    seen = []
    real = ended.let_go
    monkeypatch.setattr(streamer.ended, 'let_go', lambda *a: (seen.append(len(rounds)), real(*a)))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(streamer._poll_background())
    assert seen == [3] and not app.store.sessions and len(ended.listing(app.store)) == 1


def test_a_conversation_is_listed_once_and_not_while_it_is_open_or_gone(app):
    conversation = ended.describe(app.source)
    ended.let_go(app.store, app.events.append, app.session, conversation)
    again = Session(id='2', session_name='term-2', cwd=str(app.work), cmd='bash', auto_title='표 정리 2')
    ended.let_go(app.store, app.events.append, again, conversation)
    assert [one['title'] for one in ended.listing(app.store)] == ['표 정리 2']
    app.store.sessions['3'] = Session(id='3', session_name='term-3', cwd=str(app.work), cmd='bash', conversation=conversation)
    assert ended.listing(app.store) == []
    # Asked for all the same (a list from before): the session that has it, not a second one.
    assert asyncio.run(ended.reopen(app.store, None, ended._read()[0]['id'])) == '3'
    app.store.sessions.clear(); app.log.unlink()
    assert ended.listing(app.store) == []


def test_only_how_the_agent_runs_is_kept_of_how_it_was_started():
    assert ended.options(['--yolo', '--resume', 'x', '--permission-mode', 'plan', '-m', '--init', '--effort=high', '--', '--search']) == ['--yolo', '--permission-mode', 'plan', '--effort=high']


def test_a_damaged_list_is_set_aside_not_written_over(app):
    ended.FILE.write_text('[{"id"')
    ended.let_go(app.store, app.events.append, app.session, ended.describe(app.source))
    assert len(json.loads(ended.FILE.read_text())) == 1
    assert [p.read_text() for p in ended.FILE.parent.glob('ended.json.corrupt-*')] == ['[{"id"']


def test_the_list_needs_the_cookie(app):
    app.api.dependency_overrides.clear()
    assert app.client.get('/api/ended').status_code == 401
    assert app.client.post('/api/ended/open', json={'id': 'a' * 32}).status_code == 401


def test_an_ended_sessions_name_never_reaches_another_that_starts_with_it():
    assert tmux.exactly('term-4') == '=term-4:'
    targets = re.findall(r"""["']-t["'], *([^,\]]+)""", Path(tmux.__file__).read_text())
    assert len(targets) > 15 and set(targets) == {'exactly(session_name)'}


def test_a_full_disk_does_not_keep_an_ended_session_in_the_app(app, monkeypatch):
    def full(_): raise OSError(28, 'No space left on device')
    monkeypatch.setattr(ended, '_write', full)
    assert ended.let_go(app.store, app.events.append, app.session, ended.describe(app.source)) is None
    assert not app.store.sessions and app.events[-1]['type'] == 'removed'


def family(app, tree, provider='claude'):
    """The pane's shell (7) and what runs under it: pid -> (parent, started s, args)."""
    for pid, (_, started, args) in {7: (1, 0, ['bash']), **tree}.items():
        here = app.proc / str(pid); (here / f'task/{pid}').mkdir(parents=True, exist_ok=True)
        (here / 'cmdline').write_bytes(b''.join(a.encode() + b'\0' for a in args))
        (here / 'stat').write_text(f'{pid} (x) S ' + '0 ' * 18 + str(started * ended.os.sysconf('SC_CLK_TCK')))
        (here / f'task/{pid}/children').write_text(' '.join(str(p) for p, one in tree.items() if one[0] == pid))
    app.agents = [(app.proc / '70', provider, '70:1')]


SERVER = ['npm', 'exec', 'some-mcp']
def test_a_command_left_running_is_asked_about_and_an_agents_own_servers_are_not(app):
    ask = lambda: app.client.post('/api/kill', json={'id': '1', 'sure': False}).json()
    own = {8: (7, 0, ['agentboard-guard']), 70: (8, 1, ['claude'])}
    # Claude Code starts its tool servers again after a reconnect, days later.
    family(app, {**own, 71: (70, 90000, SERVER), 72: (71, 90000, ['sh', '-c', 'some-mcp'])})
    assert ended.job(7, app.agents) == ''
    typed = "python train.py --name '\"'\"'a b'\"'\"'"   # 'a b', as eval's own quotes carry it
    family(app, {**own, 73: (70, 90, ['/usr/bin/zsh', '-c', f"source /s.sh && eval '{typed}' < /dev/null && pwd -P"])})
    assert ask() == {'asks': ['job'], 'job': "python train.py --name 'a b'"}
    app.session.ai_state = 'working'
    assert ask()['asks'] == ['working']
    app.session.ai_state = 'idle'
    family(app, {**own, 74: (7, 90, ['python', 'serve.py'])})   # started by hand with &
    assert ask() == {'asks': ['job'], 'job': 'python serve.py'}


def test_another_agents_shell_may_have_become_its_command(app):
    own = {70: (7, 1, ['/x/codex/bin/codex'])}
    family(app, {**own, 71: (70, 5, SERVER), 72: (70, 300, ['/x/codex/bin/codex-code-mode'])}, 'codex')
    assert ended.job(7, app.agents) == ''
    family(app, {**own, 73: (70, 300, ['python', 'train.py'])}, 'codex')
    assert ended.job(7, app.agents) == 'python train.py'


def test_a_sessions_last_use_is_its_last_talk_not_its_last_output(app, monkeypatch):
    monkeypatch.setattr(routes_ended.tmux, 'last_output', AsyncMock(return_value={'term-1': 5000}))
    turn = {'request_at': 900.5, 'reply_at': 1000.7}
    monkeypatch.setattr(routes_ended.briefing, 'turn_of', lambda pid, cwd: (turn, 'claude'))
    use = lambda: app.client.get('/api/session-use').json()['sessions']['1']
    assert use() == {'usedAt': 1000, 'asks': [], 'job': ''}
    app.session.created_at = 2000   # opened again since
    assert use()['usedAt'] == 2000
    turn.clear()
    assert use()['usedAt'] == 5000


def test_how_long_claude_keeps_a_conversation_is_read_from_its_settings(app, tmp_path):
    ended.let_go(app.store, app.events.append, app.session, ended.describe(app.source))
    ended.CLAUDE_SETTINGS.write_text('{"cleanupPeriodDays": 3650}')
    assert ended.listing(app.store)[0]['until'] == int(app.log.stat().st_mtime) + 3650 * 86400
