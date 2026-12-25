"""Exercise the real launch command on private tmux sockets, never live panes."""
import asyncio
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend import commands, sessions, streamer, tmux
from backend.terminal_geometry import Viewports


@pytest.fixture
def isolated_tmux(monkeypatch):
    if not shutil.which('tmux'):
        pytest.skip('tmux is required for the isolated spawn regression test')
    with tempfile.TemporaryDirectory(prefix='ab-spawn-test-') as directory:
        root = Path(directory)
        prefix = ['tmux', '-S', str(root/'socket'), '-f', '/dev/null']
        env = {**os.environ, 'TMUX': ''}
        env.pop('AGENTBOARD_SESSION', None)
        original = asyncio.create_subprocess_exec

        async def isolated(program, *args, **kwargs):
            assert program == 'tmux'
            return await original(*prefix, *args, env=env, **kwargs)

        monkeypatch.setattr(tmux.asyncio, 'create_subprocess_exec', isolated)
        try:
            yield root
        finally:
            subprocess.run([*prefix, 'kill-server'], env=env, capture_output=True)


async def wait_for_file(path):
    for _ in range(100):
        if path.is_file():
            return path.read_text()
        await asyncio.sleep(.02)
    raise AssertionError('Private terminal did not execute the test input')


def test_clean_terminal_creation_input_output_and_scoped_environment(isolated_tmux):
    root = isolated_tmux
    cwd = root/"workspace with 'quotes' and spaces"; cwd.mkdir()
    # The clean profile must not execute a startup script or another agent.
    home=root/'home'; home.mkdir()
    (home/'.bashrc').write_text('printf unwanted > '+shlex.quote(str(root/'startup-ran'))+'\n')
    receipt=root/'receipt'

    async def scenario():
        # Keep one unrelated pane in the *private* server. This also exercises
        # a warm-server launch without borrowing any real user's tmux session.
        await tmux.tmux_run(['new-session','-d','-s','unrelated','bash --noprofile --norc'], check=True)
        before=await tmux.tmux_run(['display-message','-p','-t','unrelated','#{pane_pid}'])
        before_env=await tmux.tmux_run(['show-environment','-g'])
        store=sessions.SessionStore(); events=[]; store.set_broadcast(events.append)
        streamer=SimpleNamespace(start_stream=AsyncMock(), broadcast=events.append)
        cmd='HOME='+shlex.quote(str(home))+' bash --noprofile --norc'
        sid=await commands.apply_command(store,streamer,tmux,{'type':'spawn','cwd':str(cwd),'cmd':cmd,'reqId':'test'})
        assert sid is not None
        session=store.get(sid)
        assert await tmux.is_alive(session.session_name)
        # tmux returns before its command shell has exec'd Bash/chdir'd.
        for _ in range(100):
            info=await tmux.display_info(session.session_name)
            if info['process']=='bash' and info['cwd']==str(cwd):
                break
            await asyncio.sleep(.02)
        assert info['process']=='bash' and info['cwd']==str(cwd)
        streamer.start_stream.assert_awaited_once_with(sid,session.session_name)
        assert next(e for e in events if e['type']=='spawned')['reqId']=='test'
        await tmux.paste_text(session.session_name,
            "printf '%s|%s' \"$AGENTBOARD_SESSION\" \"$PWD\" > "+shlex.quote(str(receipt))+"; printf 'SPAWN-READY\\n'")
        await tmux.send_keys(session.session_name,'Enter')
        assert await wait_for_file(receipt) == '1|'+str(cwd)
        output=await tmux.capture_pane(session.session_name,ansi=False)
        assert 'SPAWN-READY' in output
        assert not (root/'startup-ran').exists()
        assert await tmux.tmux_run(['show-environment','-g']) == before_env
        assert await tmux.tmux_run(['display-message','-p','-t','unrelated','#{pane_pid}']) == before
    asyncio.run(scenario())


def test_cold_server_and_compound_profile_keep_environment(isolated_tmux):
    receipt=isolated_tmux/'compound'
    command="true && printf '%s' \"$AGENTBOARD_SESSION\" > "+shlex.quote(str(receipt))+"; exec bash --noprofile --norc"
    async def scenario():
        await tmux.new_session('cold',str(isolated_tmux),command)
        assert await wait_for_file(receipt) == '1'
        assert await tmux.is_alive('cold')
    asyncio.run(scenario())


def test_invalid_folder_reports_spawn_failure_without_publishing_a_session(isolated_tmux):
    async def scenario():
        store=sessions.SessionStore(); events=[]; store.set_broadcast(events.append)
        streamer=SimpleNamespace(start_stream=AsyncMock(),broadcast=events.append)
        result=await commands.apply_command(store,streamer,tmux,{'type':'spawn',
            'cwd':str(isolated_tmux/'missing'),'cmd':'bash --noprofile --norc','reqId':'failed'})
        assert result is None and not store.all()
        assert [e['type'] for e in events]==['spawn-error']
        assert events[0]['reqId']=='failed'
        assert '작업 폴더' in events[0]['error']
        streamer.start_stream.assert_not_awaited()
    asyncio.run(scenario())


def test_real_tmux_session_keeps_the_width_it_started_at(isolated_tmux, monkeypatch):
    views = Viewports()
    monkeypatch.setattr(sessions, 'viewports', views)
    monkeypatch.setattr(commands, 'viewports', views)
    first_size = isolated_tmux/'first-size'
    async def scenario():
        store = sessions.SessionStore()
        store.broadcast = lambda msg: None
        before = await store.spawn('/tmp', 'sleep 60')
        assert await tmux.pane_size(before.session_name) == (80, 40)
        views.set_shared_width(168)
        # What the command sees first: it never starts small and gets resized.
        after = await store.spawn('/tmp', f'stty size > {shlex.quote(str(first_size))}; sleep 60')
        assert (await wait_for_file(first_size)).split() == ['40', '168']
        assert await tmux.pane_size(after.session_name) == (168, 40)
        stream = SimpleNamespace(get_snapshot=AsyncMock(return_value=''), broadcast=lambda msg: None)
        for s in (before, after):
            await commands.apply_command(store, stream, tmux, {'type': 'viewport', 'id': s.id, 'device': 'desktop', 'cols': 120, 'claim': True}, ws_id=1)
        assert await tmux.pane_size(before.session_name) == (80, 40)
        assert await tmux.pane_size(after.session_name) == (168, 40)



def test_every_session_is_read_at_once_as_it_is_alone(isolated_tmux, monkeypatch):
    names = [f'term-{n}' for n in range(1, 44)]   # more than one command line takes
    async def scenario():
        for name in names:
            await tmux.tmux_run(['new-session', '-d', '-s', name, '-x', '60', '-y', '5', f"printf '\\033[31m{name} 진행\\033[0m\\n'; exec sleep 60"], check=True)
        for _ in range(100):
            alone = {name: await tmux.capture_pane(name, lines=20) for name in names[-2:]}
            if all('진행' in text for text in alone.values()):
                break
            await asyncio.sleep(.02)
        await tmux.tmux_run(['select-pane', '-t', '=term-2:', '-T', '표 | 정리'], check=True)
        alone = {name: await tmux.capture_pane(name, lines=20) for name in names}
        # One that is gone is left out, first, last or between, and takes no other with it: `term-4` is not `term-43`.
        assert await tmux.tails(['gone', *names[:9], 'term', *names[9:], 'also-gone']) == alone
        info = await tmux.every_info()
        assert info == {name: await tmux.display_info(name) for name in names} and info['term-2']['auto_title'] == '표 | 정리'

        # A round of the background loop costs two commands, however many sessions there are.
        store = sessions.SessionStore()
        for name in names[:30]:
            store.sessions[name[5:]] = sessions.Session(id=name[5:], session_name=name, cwd='/', cmd='sleep')
        ran, real, events = [], tmux.tmux_run, []
        async def counted(args, *rest, **options):
            ran.append(args[0]); return await real(args, *rest, **options)
        async def once(_, rounds=[]):
            rounds.append(1)
            if len(rounds) > 1: raise asyncio.CancelledError
        monkeypatch.setattr(tmux, 'tmux_run', counted)
        monkeypatch.setattr(sessions, 'store', store)
        monkeypatch.setattr(streamer, 'broadcast', events.append)
        monkeypatch.setattr(streamer, 'get_active_session_ids', lambda: {'3'})
        monkeypatch.setattr(streamer.asyncio, 'sleep', once)
        with pytest.raises(asyncio.CancelledError):
            await streamer._poll_background()
        assert ran == ['list-sessions', 'capture-pane']
        assert {s.process for s in store.all()} == {'sleep'} and store.get('2').auto_title == '표 | 정리'
        # The one in view is told of here too, but its state is read where it is polled.
        assert {s.id for s in store.all() if s.ai_state is None} == {'3'}
        assert await tmux.every_info() and not await tmux.tails([])
    asyncio.run(scenario())
    subprocess.run(['tmux', '-S', str(isolated_tmux/'socket'), 'kill-server'], capture_output=True)


def test_no_server_is_no_session(isolated_tmux):
    assert asyncio.run(tmux.every_info()) == {} and asyncio.run(tmux.tails(['term-1', 'term-2'])) == {}
