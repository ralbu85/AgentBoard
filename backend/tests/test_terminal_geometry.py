import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from backend import commands, terminal_geometry, streamer, ws
from backend.terminal_geometry import Viewports
from backend.tests.test_commands import FakeStore, FakeStreamer, FakeTmux, make_session

class SizedTmux(FakeTmux):
    async def pane_size(self, name):
        return self.resizes[-1] if self.resizes else (80, 40)


def test_no_viewer_resizes_a_running_session(monkeypatch):
    views=Viewports()
    monkeypatch.setattr(commands,'viewports',views)
    s=make_session()
    store,stream,tmux=FakeStore({'1':s}),FakeStreamer(),SizedTmux()
    async def command(client,kind='viewport',device='desktop',cols=160):
        await commands.apply_command(store,stream,tmux,{'type':kind,'id':'1','device':device,'cols':cols,'claim':True},ws_id=client)
    async def scenario():
        await command(2)
        await command(1,device='mobile',cols=60)
        await command(3,cols=100)
        await command(2,cols=190)
        assert set(views.viewers('1'))=={1,2,3}   # each gets the frames
        await command(2,kind='viewport-release')
        await command(3,cols=240)
        assert set(views.viewers('1'))=={1,3}
    asyncio.run(scenario())
    assert not tmux.resizes and not stream.broadcasts


def test_viewport_bounds_and_viewer_leases(monkeypatch):
    clock=[0.0]
    monkeypatch.setattr(terminal_geometry.time,'monotonic',lambda:clock[0])
    views=Viewports();monkeypatch.setattr(commands,'viewports',views)
    s=make_session();store,stream,tmux=FakeStore({'1':s}),FakeStreamer(),SizedTmux()
    async def scenario():
        for cols in [True,5,241,'140']:
            await commands.apply_command(store,stream,tmux,{'type':'viewport','id':'1','device':'desktop','cols':cols},ws_id=1)
        assert not views.viewers('1')
        await commands.apply_command(store,stream,tmux,{'type':'viewport','id':'1','device':'desktop','cols':160},ws_id=1)
    asyncio.run(scenario())
    views.update('2',20)
    assert set(views.viewers('1'))=={1} and views.sessions()=={'1','2'}
    views.release(1)
    assert views.sessions()=={'2'}
    clock[0]=16   # a backgrounded or dead client stops renewing
    assert not views.sessions()
    assert not tmux.resizes


def test_unreadable_dimensions_pause_frames_and_are_read_on_the_next_viewport(monkeypatch):
    views=Viewports();monkeypatch.setattr(commands,'viewports',views)
    s=make_session();s.geometry_verified=False
    store,stream,tmux=FakeStore({'1':s}),FakeStreamer(),SizedTmux()
    tmux.pane_size=AsyncMock(side_effect=[None,(80,40)])
    async def scenario():
        await commands.apply_command(store,stream,tmux,{'type':'viewport','id':'1','device':'desktop','cols':160},ws_id=1)
        assert not stream.broadcasts
        assert not terminal_geometry.stable(s,s.grid_revision)
        await commands.apply_command(store,stream,tmux,{'type':'viewport','id':'1','device':'desktop','cols':160},ws_id=1)
        assert terminal_geometry.stable(s,s.grid_revision)
        assert stream.broadcasts[-1]['cols']==80
    asyncio.run(scenario())
    assert not tmux.resizes


def test_mobile_can_reverify_recovered_geometry_without_resizing(monkeypatch):
    views=Viewports();monkeypatch.setattr(commands,'viewports',views)
    s=make_session();s.geometry_verified=False
    store,stream,tmux=FakeStore({'1':s}),FakeStreamer(),SizedTmux()
    tmux.pane_size=AsyncMock(return_value=(163,40))
    asyncio.run(commands.apply_command(store,stream,tmux,{'type':'viewport','id':'1','device':'mobile'},ws_id=1))
    assert not tmux.resizes
    assert s.geometry_verified and s.display_cols==163
    assert stream.broadcasts[-1]['cols']==163


def test_snapshot_drops_capture_that_overlaps_width_change(monkeypatch):
    from backend import sessions
    from backend.tests.test_streamer_helpers import _FakeTmux
    s=SimpleNamespace(id='fixture',session_name='fixture',grid_revision=1,resizing=False)
    fake=_FakeTmux()
    async def racing_capture(*args,**kwargs):
        s.grid_revision+=1
        return 'old-width\n', None
    fake.capture_with_cursor=racing_capture
    monkeypatch.setattr(streamer,'tmux',fake)
    monkeypatch.setattr(sessions,'store',SimpleNamespace(get=lambda _:s))
    assert asyncio.run(streamer.get_snapshot('fixture','fixture'))==''


def test_remote_viewport_uses_browser_identity_and_tracks_split_view(monkeypatch):
    fake_ws=SimpleNamespace()
    send=AsyncMock(return_value=True)
    monkeypatch.setattr(ws.registry,'send',send)
    monkeypatch.setattr(ws,'_ws_viewports',{})
    asyncio.run(ws._handle_msg({'type':'viewport','id':'remote:7','device':'desktop','cols':130,'wsId':999},fake_ws))
    assert send.call_args.args==('remote',{'type':'viewport','id':'7','device':'desktop','cols':130,'wsId':id(fake_ws)})
    assert ws._ws_viewports[id(fake_ws)]=={('remote','7')}
    asyncio.run(ws._handle_msg({'type':'viewport-release','id':'remote:7'},fake_ws))
    assert not ws._ws_viewports[id(fake_ws)]


def test_shared_width_follows_the_window_in_use_not_one_left_open(monkeypatch):
    views=Viewports()
    views.set_shared_width(168)
    assert views.shared_cols==168  # nothing known yet: any desktop may seed it
    views.set_shared_width(240)
    assert views.shared_cols==168  # a forgotten window's heartbeat cannot override
    views.set_shared_width(240,claim=True)
    assert views.shared_cols==240


def test_desktop_width_command_is_bounded_and_needs_no_session(monkeypatch):
    views=Viewports();monkeypatch.setattr(commands,'viewports',views)
    store,stream,tmux=FakeStore({}),FakeStreamer(),SizedTmux()
    async def scenario():
        for cols in [True,79,241,'140',None]:
            await commands.apply_command(store,stream,tmux,{'type':'desktop-width','cols':cols,'claim':True})
        assert views.shared_cols is None
        await commands.apply_command(store,stream,tmux,{'type':'desktop-width','cols':168})
        await commands.apply_command(store,stream,tmux,{'type':'desktop-width','cols':200,'claim':'yes'})
        assert views.shared_cols==168
        await commands.apply_command(store,stream,tmux,{'type':'desktop-width','cols':200,'claim':True})
        assert views.shared_cols==200
    asyncio.run(scenario())
    assert not tmux.resizes


def test_shared_width_is_relayed_to_every_agent(monkeypatch):
    views=Viewports();monkeypatch.setattr(commands,'viewports',views)
    send=AsyncMock(return_value=True)
    monkeypatch.setattr(ws.registry,'send',send)
    monkeypatch.setattr(ws.registry,'all_hosts',lambda:[{'host':'office'},{'host':'lab'}])
    asyncio.run(ws._handle_msg({'type':'desktop-width','cols':168,'claim':True},SimpleNamespace()))
    assert [c.args[0] for c in send.call_args_list]==['office','lab']
    assert send.call_args.args[1]['cols']==168 and send.call_args.args[1]['claim'] is True
    assert views.shared_cols==168


def test_new_session_starts_at_the_shared_width(monkeypatch):
    from backend import sessions
    views=Viewports();views.set_shared_width(168);monkeypatch.setattr(sessions,'viewports',views)
    fake=SimpleNamespace(new_session=AsyncMock(),is_alive=AsyncMock(return_value=True),resize_window=AsyncMock())
    monkeypatch.setattr(sessions,'tmux',fake)
    store=sessions.SessionStore()
    store.broadcast=lambda msg:None
    s=asyncio.run(store.spawn('/tmp','bash'))
    assert fake.new_session.call_args.args==(s.session_name,'/tmp','bash',168,40)
    assert fake.resize_window.call_args.args==(s.session_name,168,40)
    assert s.display_cols==168


def test_before_any_desktop_reports_a_new_session_takes_the_newest_sessions_width(monkeypatch):
    from backend import sessions
    views=Viewports();monkeypatch.setattr(sessions,'viewports',views)
    fake=SimpleNamespace(new_session=AsyncMock(),is_alive=AsyncMock(return_value=True),resize_window=AsyncMock())
    monkeypatch.setattr(sessions,'tmux',fake)
    store=sessions.SessionStore()
    store.broadcast=lambda msg:None
    first=asyncio.run(store.spawn('/tmp','bash'))
    assert first.display_cols==sessions.CANONICAL_COLS
    first.display_cols=200   # e.g. a session recovered after a restart
    second=asyncio.run(store.spawn('/tmp','bash'))
    assert fake.resize_window.call_args.args==(second.session_name,200,40)
