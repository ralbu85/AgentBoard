import json
import os
from urllib.parse import quote

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import briefing, drop, routes_drop, routes_session_view, session_state
from backend.auth import OriginGuard

KEY = 'd' * 40
HEAD = {'x-drop-key': KEY}


def session(identity, cwd, **fields):
    return {'id': identity, 'sessionName': f'term-{identity}', 'cwd': str(cwd), 'status': 'running', **fields}


@pytest.fixture
def box(tmp_path, monkeypatch):
    """Two shown workspaces, one put away, one on another machine."""
    for name in ('Paper_C', 'Lecture', 'Old', 'a/Same', 'b/Same'):
        (tmp_path / name).mkdir(parents=True)
    listed = [session('1', tmp_path / 'Paper_C'), session('2', tmp_path / 'Lecture'), session('3', tmp_path / 'Old'),
              session('4', tmp_path / 'a/Same'), session('5', tmp_path / 'b/Same'),
              session('office:1', '/home/me/Remote', host='office')]
    monkeypatch.setattr(session_state, 'sessions', lambda: listed)
    hidden = json.dumps(['local', 'term-3', str(tmp_path / 'Old')], ensure_ascii=False, separators=(',', ':'))
    monkeypatch.setattr(routes_session_view, 'read_state', lambda: {'visibility': {hidden: True}})
    monkeypatch.setattr(drop, 'KEY_FILE', tmp_path / '.drop.key')
    monkeypatch.setattr(briefing, 'KEY_FILE', tmp_path / '.briefing.key')
    drop.KEY_FILE.write_text(KEY + '\n')
    briefing.KEY_FILE.write_text('b' * 40 + '\n')
    app = FastAPI()
    app.add_middleware(OriginGuard)
    app.include_router(routes_drop.router)
    return TestClient(app), tmp_path


def put(client, workspace, name, body=b'hello', headers=HEAD):
    return client.post('/api/drop', params={'workspace': workspace, 'name': name}, content=body, headers=headers)


def test_only_its_own_key_hands_a_file_over(box):
    client, root = box
    assert put(client, 'Paper_C', 'a.txt', headers={}).status_code == 401
    assert put(client, 'Paper_C', 'a.txt', headers={'x-drop-key': 'x' * 40}).status_code == 401
    # The key that reads the briefing doesn't put a file here, and a page of another site can't either.
    assert put(client, 'Paper_C', 'a.txt', headers={'x-drop-key': 'b' * 40}).status_code == 401
    assert put(client, 'Paper_C', 'a.txt', headers={'x-briefing-key': 'b' * 40}).status_code == 401
    assert put(client, 'Paper_C', 'a.txt', headers={**HEAD, 'sec-fetch-site': 'cross-site'}).status_code == 403
    assert client.get('/api/drop', params={'workspace': 'Paper_C', 'name': 'a.txt'}, headers=HEAD).status_code == 405
    assert not (root / 'Paper_C' / '_muse').exists()
    drop.KEY_FILE.unlink()
    assert put(client, 'Paper_C', 'a.txt').status_code == 404


def test_a_file_lands_in_the_workspaces_folder_and_never_over_another(box):
    client, root = box
    first = put(client, 'Paper_C', '리뷰어 의견.pdf', b'%PDF one')
    assert first.status_code == 200
    assert first.json() == {'ok': True, 'name': '리뷰어 의견.pdf', 'path': str(root / 'Paper_C/_muse/리뷰어 의견.pdf'), 'size': 8,
                            'existed': False}
    again = put(client, str(root / 'Paper_C'), '리뷰어 의견.pdf', b'%PDF two')      # by the briefing's path
    assert again.json()['name'] == '리뷰어 의견 (2).pdf'
    folder = root / 'Paper_C' / '_muse'
    assert (folder / '리뷰어 의견.pdf').read_bytes() == b'%PDF one' and (folder / '리뷰어 의견 (2).pdf').read_bytes() == b'%PDF two'
    assert sorted(os.listdir(folder)) == ['리뷰어 의견 (2).pdf', '리뷰어 의견.pdf']     # no part left behind
    assert os.listdir(root / 'Paper_C') == ['_muse']


def test_only_a_workspace_the_app_shows_on_this_machine(box):
    client, root = box
    for workspace in ('Nowhere', 'Old', str(root / 'Old'), 'Remote', '/home/me/Remote', str(root), '/etc', 'Paper_C/_muse', '..'):
        assert put(client, workspace, 'a.txt').status_code == 404, workspace
    assert put(client, 'Same', 'a.txt').status_code == 409                       # two folders of that name
    assert put(client, str(root / 'b/Same'), 'a.txt').status_code == 200
    assert not (root / 'a/Same/_muse').exists() and not (root / 'Old/_muse').exists()


def test_a_name_is_a_name(box):
    client, root = box
    for name in ('../a.txt', 'sub/a.txt', '/etc/cron.d/x', '.env', '.gitignore', '..', 'a\\b.txt', 'a\nb.txt', '가' * 80, '   '):
        assert put(client, 'Lecture', name).status_code == 400, name
    assert not (root / 'Lecture' / '_muse').exists() and not (root / 'a.txt').exists()
    assert put(client, 'Lecture', 'a.txt', b'').status_code == 400               # nothing in it
    assert os.listdir(root / 'Lecture' / '_muse') == []


def test_what_is_too_big_or_too_many_is_refused_whole(box, monkeypatch):
    client, root = box
    monkeypatch.setattr(drop, 'LIMIT', 10)
    assert put(client, 'Lecture', 'big.bin', b'x' * 11).status_code == 413       # by the length it states
    assert not (root / 'Lecture' / '_muse').exists()
    assert put(client, 'Lecture', 'big.bin', iter([b'x' * 6, b'x' * 6])).status_code == 413   # and by what arrives
    assert os.listdir(root / 'Lecture' / '_muse') == []
    monkeypatch.setattr(drop, 'HOLDS', 2)
    assert [put(client, 'Lecture', f'{i}.txt').status_code for i in range(3)] == [200, 200, 507]


def test_the_folder_is_never_a_link_to_somewhere_else(box):
    client, root = box
    (root / 'elsewhere').mkdir()
    (root / 'Lecture' / '_muse').symlink_to(root / 'elsewhere')
    assert put(client, 'Lecture', 'a.txt').status_code == 409
    assert os.listdir(root / 'elsewhere') == []
    (root / 'Paper_C' / '_muse').write_text('a file of that name')
    assert put(client, 'Paper_C', 'a.txt').status_code == 409


def test_the_same_file_sent_again_gets_no_second_name(box):
    client, root = box
    folder = root / 'Paper_C' / '_muse'
    assert put(client, 'Paper_C', 'upload.xlsx', b'PK one').json()['name'] == 'upload.xlsx'
    again = put(client, 'Paper_C', 'upload.xlsx', b'PK one').json()
    assert (again['name'], again['existed'], again['path']) == ('upload.xlsx', True, str(folder / 'upload.xlsx'))
    assert os.listdir(folder) == ['upload.xlsx']
    # Other bytes under that name are another file; sent again, they are the one beside it.
    assert put(client, 'Paper_C', 'upload.xlsx', b'PK two').json()['name'] == 'upload (2).xlsx'
    again = put(client, 'Paper_C', 'upload.xlsx', b'PK two').json()
    assert (again['name'], again['existed']) == ('upload (2).xlsx', True)
    assert sorted(os.listdir(folder)) == ['upload (2).xlsx', 'upload.xlsx']
    assert (folder / 'upload.xlsx').read_bytes() == b'PK one'


def test_a_korean_name_arrives_as_written_in_either_encoding(box):
    client, root = box
    name = '2026-2학기 출석부.csv'
    for spelled in (quote(name), quote(name.encode('cp949')), quote(name).replace('%20', '+')):
        got = client.post(f'/api/drop?workspace=Lecture&name={spelled}', content=spelled.encode(), headers=HEAD)
        assert got.status_code == 200 and got.json()['name'].startswith('2026-2학기 출석부'), spelled
    assert sorted(os.listdir(root / 'Lecture' / '_muse')) == ['2026-2학기 출석부 (2).csv', '2026-2학기 출석부 (3).csv', '2026-2학기 출석부.csv']
    # Bytes that are a name in neither: refused, not kept as marks.
    assert client.post('/api/drop?workspace=Lecture&name=%FF%FF.csv', content=b'x', headers=HEAD).status_code == 400
    assert len(os.listdir(root / 'Lecture' / '_muse')) == 3
