import asyncio
import json
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import briefing as b, routes_briefing, routes_session_view, session_state, sessions
from backend.auth import OriginGuard

KEY = 'k' * 40


def client(tmp_path, monkeypatch, key=KEY):
    monkeypatch.setattr(b, 'KEY_FILE', tmp_path / '.briefing.key')
    if key is not None:
        b.KEY_FILE.write_text(key + '\n')

    async def collect(workspace, hours):
        return {'sessions': [], 'workspace': workspace, 'hours': hours}
    monkeypatch.setattr(b, 'collect', collect)
    app = FastAPI()
    app.add_middleware(OriginGuard)
    app.include_router(routes_briefing.router)
    return TestClient(app)


def test_without_a_key_file_there_is_no_briefing(tmp_path, monkeypatch):
    assert client(tmp_path, monkeypatch, key=None).get('/api/briefing', headers={'x-briefing-key': ''}).status_code == 404
    # A key too short to be one is no key: an empty file must not let an empty header in.
    for short in ('', 'abc'):
        assert client(tmp_path, monkeypatch, key=short).get('/api/briefing', headers={'x-briefing-key': short}).status_code == 404


def test_only_the_key_opens_it_and_it_only_reads(tmp_path, monkeypatch):
    c = client(tmp_path, monkeypatch)
    assert c.get('/api/briefing').status_code == 401
    assert c.get('/api/briefing', headers={'x-briefing-key': KEY[:-1] + 'x'}).status_code == 401
    # The app's own cookie is not this key.
    assert c.get('/api/briefing', headers={'cookie': 'token=anything'}).status_code == 401
    ok = c.get('/api/briefing?workspace=Paper&hours=24', headers={'x-briefing-key': KEY})
    assert ok.status_code == 200 and ok.json() == {'sessions': [], 'workspace': 'Paper', 'hours': 24}
    assert c.get('/api/briefing?hours=0', headers={'x-briefing-key': KEY}).status_code == 422
    for method in ('post', 'put', 'delete'):
        assert getattr(c, method)('/api/briefing', headers={'x-briefing-key': KEY}).status_code == 405


def test_what_is_shaped_like_a_credential_leaves_masked():
    for secret in ('password: hunter2!', 'TOKEN=abcd1234', '비번은 q1w2e3r4', 'sk-proj-abcdefghijklmnopqrst',
                   'Authorization: Bearer abcdefghijklmnop1234', 'a3f9c2d17e5b4a6f8c0d1e2f3a4b5c6d7e8f9a0b',
                   '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----'):
        out = b.redact('앞 ' + secret + ' 뒤')
        assert b.MASK in out and out.startswith('앞 ') and out.endswith(' 뒤')
        for piece in ('hunter2', 'abcd1234', 'q1w2e3r4', 'abcdefghij', 'a3f9c2d1', 'AAAA'):
            assert piece not in out
    # Prose, paths and names stay as written.
    for plain in ('비밀번호는 바꿨습니다', '/workspace/BALAB_Prof/Lecture_STML_2026/site/upload/serve.sh',
                  'the token count went from 1200 to 800', 'a_very_long_function_name_without_any_digits'):
        assert b.redact(plain) == plain


def test_a_long_answer_keeps_how_it_opens_and_how_it_closes():
    assert b.ends('짧은 답입니다.') == '짧은 답입니다.'
    long = '고쳤습니다.\n\n' + '\n\n'.join(f'{i}번째 설명 ' + '가' * 150 for i in range(10)) + '\n\n인용 두 개를 뺄지 확인이 필요합니다.'
    out = b.ends(long)
    assert len(out) <= b.REPLY_LIMIT + 10
    assert out.startswith('고쳤습니다.\n(중략)\n') and out.endswith('인용 두 개를 뺄지 확인이 필요합니다.')
    # One paragraph longer than the room: its start and its end.
    out = b.ends('가' * 500 + '나' * 2000)
    assert out.startswith('가' * 100) and out.endswith('나' * 100) and len(out) <= b.REPLY_LIMIT + 10


def rows(path, items):
    path.write_text(''.join(json.dumps(item, ensure_ascii=False) + '\n' for item in items))
    return path


def user(text, at='2026-12-21T07:00:00Z'):
    return {'type': 'user', 'timestamp': at, 'message': {'role': 'user', 'content': text}}


def agent(*parts, at='2026-12-21T07:05:00Z'):
    return {'type': 'assistant', 'timestamp': at, 'message': {'role': 'assistant', 'content': list(parts)}}


def text(value):
    return {'type': 'text', 'text': value}


def tool(identity, command):
    return {'type': 'tool_use', 'id': identity, 'name': 'Bash', 'input': {'command': command}}


def result(identity):
    return {'type': 'user', 'timestamp': '2026-12-21T07:04:00Z',
            'message': {'role': 'user', 'content': [{'type': 'tool_result', 'tool_use_id': identity, 'content': 'SECRET OUTPUT'}]}}


def test_the_last_turn_is_one_request_line_and_the_answer_after_it(tmp_path):
    path = rows(tmp_path / 't.jsonl', [
        user('예전 요청'), agent(text('예전 답')),
        user('2장 선행연구 문단\n줄여줘', at='2026-12-21T07:01:00Z'),
        agent({'type': 'thinking', 'thinking': '속으로 한 생각'}, text('먼저 읽어 보겠습니다.'), tool('t1', 'cat ch2.tex')),
        result('t1'),
        agent(text('세 문단을 둘로 줄였습니다.'), at='2026-12-21T07:06:00Z'),
    ])
    turn = b.last_turn(path, 'claude')
    assert turn['request'] == '2장 선행연구 문단 줄여줘'
    assert turn['reply'] == '세 문단을 둘로 줄였습니다.'
    assert turn['pending'] == ''
    assert turn['request_at'] < turn['reply_at']
    # Nothing but those: no reasoning, no tool output, no earlier turn.
    assert not any(word in json.dumps(turn, ensure_ascii=False) for word in ('속으로', 'SECRET', '예전'))


def test_a_tool_with_nothing_after_it_is_what_runs_or_waits(tmp_path):
    path = rows(tmp_path / 't.jsonl', [user('배포해줘'), agent(text('배포합니다.'), tool('t1', './deploy.sh --token=abcd1234efgh'))])
    turn = b.last_turn(path, 'claude')
    assert turn['pending'] == 'Bash: ./deploy.sh --token=' + b.MASK
    # An interruption is not a request, and a request with no answer yet has none.
    path = rows(tmp_path / 'u.jsonl', [user('첫 요청'), agent(text('답')), user('[Request interrupted by user]'), user('다시 해줘')])
    assert b.last_turn(path, 'claude') == {'request': '다시 해줘', 'request_at': b.task_titles.timestamp('2026-12-21T07:00:00Z'),
                                          'reply': '', 'reply_at': 0, 'pending': ''}
    path = rows(tmp_path / 'v.jsonl', [user('첫 요청'), agent(text('답')), user('[Request interrupted by user]')])
    assert b.last_turn(path, 'claude')['request'] == '첫 요청'


def test_a_request_far_above_the_end_is_still_found(tmp_path, monkeypatch):
    monkeypatch.setattr(b, 'SPANS', (400, 4000, 1 << 22))
    path = rows(tmp_path / 't.jsonl', [user('긴 작업 시작')] + [agent(text(f'{i}단계를 마쳤습니다. ' + '가' * 40)) for i in range(12)])
    turn = b.last_turn(path, 'claude')
    assert turn['request'] == '긴 작업 시작' and turn['reply'].startswith('11단계')


def session(identity, cwd, **fields):
    return {'id': identity, 'sessionName': f'term-{identity}', 'cwd': cwd, 'status': 'running', 'aiState': 'idle',
            'createdAt': 1, 'lastActivityAt': 0, 'completionAt': 0, 'completionUnread': False, **fields}


def test_the_briefing_follows_what_the_app_shows(monkeypatch):
    import time
    now = time.time()
    listed = [session('1', '/w/Paper_B', aiState='waiting', taskTitle='서론 수정'),
              session('2', '/w/Paper_B', completionAt=now - 3 * 3600, completionUnread=True),
              session('3', '/w/Lecture', completionAt=now - 50 * 3600),
              session('4', '/w/Lecture', aiState='working'),
              session('5', '/w/Old')]
    monkeypatch.setattr(session_state, 'snapshot', lambda: {'sessions': listed})
    hidden = json.dumps(['local', 'term-5', '/w/Old'], separators=(',', ':'))
    monkeypatch.setattr(routes_session_view, 'read_state', lambda: {'visibility': {hidden: True}})
    live = {s['id']: SimpleNamespace(status='running', pane_pid=100 + int(s['id'])) for s in listed}
    monkeypatch.setattr(sessions, 'store', SimpleNamespace(get=live.get, titles={'1': '논문 B'}))
    turns = {101: ({'request': '서론 줄여줘', 'request_at': now - 600, 'reply': '줄였습니다. 확인해 주세요.', 'reply_at': now - 300,
                    'pending': ''}, 'claude')}
    monkeypatch.setattr(b, 'turn_of', lambda pid, cwd: turns.get(pid, ({}, '')))

    async def changed(cwd):
        return 2 if cwd == '/w/Paper_B' else None
    monkeypatch.setattr(b, 'changed_files', changed)

    out = asyncio.run(b.collect())
    assert [s['id'] for s in out['sessions']] == ['1', '2', '3', '4']      # most recent first, the unknown last
    assert out['hidden'] == 1 and out['counts'] == {'sessions': 4, 'working': 1, 'waiting': 1, 'unread': 1}
    first = out['sessions'][0]
    assert (first['workspace'], first['name'], first['task'], first['agent'], first['state']) == ('Paper_B', '논문 B', '서론 수정', 'claude', 'waiting')
    assert (first['last_request'], first['last_reply'], first['changed_files'], first['minutes_ago']) == ('서론 줄여줘', '줄였습니다. 확인해 주세요.', 2, 5)
    assert first['active_at'].endswith('Z')
    # A day's briefing keeps what is running, waiting or unchecked, and drops what went quiet.
    assert [s['id'] for s in asyncio.run(b.collect(hours=24))['sessions']] == ['1', '2', '4']
    assert [s['id'] for s in asyncio.run(b.collect(workspace='lecture'))['sessions']] == ['3', '4']
