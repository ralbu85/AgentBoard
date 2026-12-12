import asyncio
import json
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend import config, routes_session_view as view, ws


def test_shared_operations_persist_without_overwriting_other_sessions(tmp_path,monkeypatch):
    monkeypatch.setattr(view,'STATE_FILE',tmp_path/'view.json')
    events=[]
    monkeypatch.setattr(ws,'broadcast',events.append)
    app=FastAPI();app.include_router(view.router)
    with TestClient(app) as client:
        assert client.get('/api/session-view').status_code==401
        client.cookies.set('token',config.AUTH_TOKEN)
        assert client.post('/api/session-view',json={'action':'visibility','key':'a','hidden':True},headers={'origin':'https://foreign.test'}).status_code==403
        for key in ['a','b']:
            assert client.post('/api/session-view',json={'action':'visibility','key':key,'hidden':True}).status_code==200
        client.post('/api/session-view',json={'action':'visibility','key':'a','hidden':False})
        client.post('/api/session-view',json={'action':'seed','items':['a','c']})
        client.post('/api/session-view',json={'action':'order','key':'workspace','items':['b','a']})
        state=client.get('/api/session-view').json()
        assert state['visibility']=={'a':False,'b':True,'c':True}
        assert state['orders']=={'workspace':['b','a']}
        assert state['revision']==5
        assert json.loads(view.STATE_FILE.read_text())==state
        assert events[-1]=={'type':'session-view',**state}


def test_cleanup_only_ended_online_sessions_once_preserves_records(tmp_path,monkeypatch):
    monkeypatch.setattr(view,'STATE_FILE',tmp_path/'view.json')
    events=[]
    monkeypatch.setattr(ws,'broadcast',events.append)
    records=[dict(id=str(i),sessionName='term-'+str(i),cwd='/연구',host='local',createdAt=100,status=status,aiState='idle',online=online)
             for i,(status,online) in enumerate([('running',True),('completed',True),('stopped',True),('completed',False)])]
    view.retire_ended(records)
    state=view.read_state()
    key=lambda i:json.dumps(['local','term-'+str(i),'/연구'],ensure_ascii=False,separators=(',',':'))
    assert state['visibility']=={key(1):True,key(2):True}
    assert len(records)==4 and records[0]['status']=='running'
    assert len(events)==1
    state['visibility'][key(1)]=False
    view.commit(state)
    view.retire_ended(records)
    assert view.read_state()['visibility'][key(1)] is False
    assert len(events)==2
    records[1]['createdAt']=200
    view.retire_ended(records)
    assert view.read_state()['visibility'][key(1)] is True
    assert len(events)==3


def test_status_broadcast_cleans_tabs_but_idle_update_does_not(tmp_path,monkeypatch):
    from backend.sessions import Session
    monkeypatch.setattr(view,'STATE_FILE',tmp_path/'view.json')
    session=Session(id='1',session_name='owned-test',cwd='/project',cmd='codex',created_at=123)
    monkeypatch.setattr(ws.store,'get',lambda sid:session)
    monkeypatch.setattr(ws,'clients',set())
    monkeypatch.setattr(ws.push,'maybe_push',lambda msg:None)
    ws.broadcast({'type':'aiState','id':'1','state':'idle'})
    assert not view.STATE_FILE.exists()
    ws.broadcast({'type':'status','id':'1','status':'completed'})
    assert view.read_state()['visibility']=={'["local","owned-test","/project"]':True}


def _client(tmp_path, monkeypatch):
    monkeypatch.setattr(view, 'STATE_FILE', tmp_path/'view.json')
    events = []
    monkeypatch.setattr(ws, 'broadcast', events.append)
    app = FastAPI(); app.include_router(view.router)
    client = TestClient(app)
    client.cookies.set('token', config.AUTH_TOKEN)
    return client, events


def test_open_tabs_are_shared_per_workspace_and_merge_between_devices(tmp_path, monkeypatch):
    client, events = _client(tmp_path, monkeypatch)
    key = '["local","/연구"]'
    post = lambda **body: client.post('/api/session-view', json=body)
    pdf = {'id': '/연구/a.pdf', 'type': 'pdf', 'path': '/연구/a.pdf', 'name': 'a.pdf', 'content': '/api/file-raw?path=%2F%EC%97%B0%EA%B5%AC%2Fa.pdf'}
    page = {'id': '/연구/c.ipynb', 'type': 'notebook', 'path': '/연구/c.ipynb', 'name': 'c.ipynb'}
    # Each device adds the tabs it kept before sharing; a file both had is listed once.
    assert post(action='tab-seed', key=key, tabs=[pdf]).status_code == 200
    post(action='tab-seed', key=key, tabs=[{**pdf, 'id': 'other-id', 'name': 'other.pdf'}, page])
    assert [t['id'] for t in view.read_state()['tabs'][key]] == [pdf['id'], page['id']]
    # Two devices opening tabs one after the other both keep theirs.
    post(action='tab-open', key=key, tab={'id': '/연구/b.md', 'type': 'markdown', 'path': '/연구/b.md', 'name': 'b.md'})
    post(action='tab-open', key=key, tab=page)
    # Opening the same file again updates it in place.
    post(action='tab-open', key=key, tab={**pdf, 'name': 'renamed.pdf'})
    tabs = view.read_state()['tabs'][key]
    assert [t['id'] for t in tabs] == [pdf['id'], page['id'], '/연구/b.md']
    assert tabs[0]['name'] == 'renamed.pdf'
    # Order places terminal tabs by id among the rest; unlisted tabs stay at the end.
    post(action='tab-order', key=key, items=['terminal:3', page['id'], pdf['id'], 'log:3'])
    assert [t['id'] for t in view.read_state()['tabs'][key]] == ['terminal:3', page['id'], pdf['id'], '/연구/b.md']
    post(action='tab-close', key=key, id=pdf['id'])
    assert [t['id'] for t in view.read_state()['tabs'][key]] == ['terminal:3', page['id'], '/연구/b.md']
    assert events[-1] == {'type': 'session-view', **view.read_state()}
    # Picking a tab is kept for devices that come back, without telling every device now.
    announced = len(events)
    state = post(action='tab-select', key=key, id=page['id'], device='phone').json()
    assert len(events) == announced
    assert state['selected'] == {key: page['id']}
    assert state['last'] == {'key': key, 'id': page['id'], 'revision': state['revision'], 'device': 'phone'}


def test_web_tabs_saved_before_the_in_app_browser_was_removed_are_left_out(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)
    view.STATE_FILE.write_text(json.dumps({'revision': 3, 'tabs': {'k': [
        {'id': 'browser:1', 'type': 'browser', 'path': 'browser:1', 'name': 'example.com'},
        {'id': '/a.md', 'type': 'markdown', 'path': '/a.md', 'name': 'a.md'}]}}))
    assert [t['id'] for t in client.get('/api/session-view').json()['tabs']['k']] == ['/a.md']


def test_shared_tabs_refuse_terminal_entries_content_and_oversized_lists(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)
    post = lambda **body: client.post('/api/session-view', json=body)
    assert post(action='tab-open', key='k', tab={'id': 'terminal:1', 'type': 'terminal'}).status_code == 422
    assert post(action='tab-open', key='k', tab={'id': '/a', 'type': 'code', 'content': 'x' * 9000}).status_code == 422
    assert post(action='tab-open', key='k', tab={'id': 'browser:1', 'type': 'browser', 'path': 'browser:1'}).status_code == 422
    for i in range(view.MAX_TABS):
        assert post(action='tab-open', key='k', tab={'id': f'/f{i}', 'type': 'code', 'path': f'/f{i}'}).status_code == 200
    assert post(action='tab-open', key='k', tab={'id': '/one-more', 'type': 'code', 'path': '/one-more'}).status_code == 400
    assert len(view.read_state()['tabs']['k']) == view.MAX_TABS


def test_workspace_list_is_shared_and_folders_from_every_device_join(tmp_path, monkeypatch):
    client, _ = _client(tmp_path, monkeypatch)
    post = lambda **body: client.post('/api/session-view', json=body)
    a, b, c = '["local","/a"]', '["local","/b"]', '["local","/c"]'
    post(action='workspace-seed', folders=['/a', '/b'], items=[b, a], hiddenKeys=[a], baseline={a: 10})
    # Another device's folders join; its order and hidden list don't replace the shared ones.
    post(action='workspace-seed', folders=['/c'], items=[c], hiddenKeys=[])
    spaces = view.read_state()['workspaces']
    assert spaces == {'folders': ['/a', '/b', '/c'], 'order': [b, a], 'hidden': [a], 'baseline': {a: 10}}
    post(action='workspace-restore', key=a)
    post(action='workspace-hide', key=c)
    post(action='workspace-add', key='["local","/d"]', cwd='/d')
    post(action='workspace-order', items=[a, b], baseline={a: 20, b: 5})
    spaces = view.read_state()['workspaces']
    assert spaces == {'folders': ['/a', '/b', '/c', '/d'], 'order': [a, b], 'hidden': [c], 'baseline': {a: 20, b: 5}}
