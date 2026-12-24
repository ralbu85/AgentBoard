import json
import sqlite3
from types import SimpleNamespace

from backend import agents, progress as p, task_titles as t
from backend.tests.test_antigravity import ID, add, conversation, response, tool, user, call


def claude(role, *parts, at='2026-12-24T01:00:00Z'):
    content = [{'type': 'text', 'text': part} if isinstance(part, str) else part for part in parts]
    return {'type': role, 'timestamp': at, 'message': {'role': role, 'content': content}}


def codex(role=None, text='', **payload):
    body = {'type': 'message', 'role': role, 'content': [{'type': 'output_text', 'text': text}]} if role else payload
    return {'type': 'response_item', 'timestamp': '2026-12-24T01:00:00Z', 'payload': body}


def write(path, *items):
    with path.open('a') as stream:
        stream.write(''.join(json.dumps(item, ensure_ascii=False) + '\n' for item in items))
    return path


def test_the_first_line_that_says_something_without_its_markup():
    for text, line in {
        '**옮겼습니다.** 이제 `/w/a`에 있습니다.\n\n둘째 문단': '옮겼습니다. 이제 /w/a에 있습니다.',
        '작업: 표 정리\n\n세 줄을 고쳤습니다.': '세 줄을 고쳤습니다.',
        '## 결론\n---\n| 가 | 나 |\n|---|---|\n- [표](a.xlsx)를 고쳤습니다:': '표를 고쳤습니다',
        '# 결론': '결론',
        '```\ncode\n```\n끝났습니다.': '끝났습니다.',
        '판단한 근거*만* 남겼고 2 * 3은 그대로': '판단한 근거만 남겼고 2 * 3은 그대로',
        '1. 먼저 읽습니다': '먼저 읽습니다',
        '2026년 계획입니다': '2026년 계획입니다',
        '\n---\n': '',
    }.items():
        assert p.headline(text) == line, text
    assert p.headline('비번은 q1w2e3r4 입니다') == '비번은 ••• 입니다'
    assert len(p.headline('가' * 500)) == p.LINE + 1


def test_a_turn_reads_the_same_from_every_agent(tmp_path):
    done = {'request': '표를 고쳐줘', 'said': '고쳤습니다.', 'doing': ''}
    running = {'request': '표를 고쳐줘', 'said': '먼저 읽겠습니다.', 'doing': 'Read the table'}
    now = lambda turns, path, provider: {key: value for key, value in turns.read(path, provider).items() if key != 'at'}

    turns, path = p.Turns(), tmp_path / 'claude.jsonl'
    write(path, claude('user', '예전 요청'), claude('assistant', '예전 답'), claude('user', '표를 고쳐줘'),
          claude('assistant', {'type': 'thinking', 'thinking': '먼저 읽겠습니다.'}),
          claude('assistant', {'type': 'tool_use', 'id': 't1', 'name': 'Bash', 'input': {'command': 'cat t', 'description': 'Read the table'}}))
    assert now(turns, path, 'claude') == running
    write(path, claude('user', {'type': 'tool_result', 'tool_use_id': 't1', 'content': 'x'}), claude('assistant', '고쳤습니다.', at='2026-12-24T01:05:00Z'))
    assert now(turns, path, 'claude') == done and turns.read(path, 'claude')['at'] == '2026-12-24T01:05:00Z'

    path = tmp_path / 'codex.jsonl'
    write(path, codex('user', '표를 고쳐줘'), codex('assistant', '먼저 읽겠습니다.'),
          codex(type='function_call', name='shell', call_id='c1', arguments=json.dumps({'description': 'Read the table'})))
    assert now(turns, path, 'codex') == running
    write(path, codex(type='function_call_output', call_id='c1'), codex('assistant', '고쳤습니다.'))
    assert now(turns, path, 'codex') == done

    path = conversation(tmp_path / 'conversations', [user('표를 고쳐줘'), response('먼저 읽겠습니다.', [call('a1', 'run_command', {'toolSummary': 'Read the table'})]),
                                                     tool('a1', 'run_command', {}, '', status=2)])
    assert now(turns, path, 'antigravity') == running
    with sqlite3.connect(path) as db:
        db.execute('update steps set status = 3 where idx = 2')
    add(path, [response('고쳤습니다.')])
    assert now(turns, path, 'antigravity') == done


def test_a_new_request_takes_the_last_answers_place_and_only_new_records_are_read(tmp_path, monkeypatch):
    turns, path = p.Turns(), write(tmp_path / 'log.jsonl', claude('user', '첫 요청'), claude('assistant', '첫 답'))
    assert turns.read(path, 'claude')['said'] == '첫 답'
    monkeypatch.setattr(p.conversations, 'last_turn', None)    # the whole is read once
    write(path, claude('user', '둘째 요청'))
    now = turns.read(path, 'claude')
    assert (now['request'], now['said']) == ('둘째 요청', '')
    monkeypatch.undo()
    # A file written anew is read anew.
    path.write_text(''); write(path, claude('user', '셋째'))
    assert turns.read(path, 'claude')['request'] == '셋째'
    turns.keep(set())
    assert not turns.turns


def test_antigravitys_own_name_for_a_conversation_is_its_title(tmp_path, monkeypatch):
    path = conversation(tmp_path / 'conversations', [user('표를 고쳐줘'), response('고쳤습니다.')])
    reader = t.Reader()
    monkeypatch.setattr(t, 'exact_source', lambda pid, cwd: (path, 'antigravity', '1:1') if pid else None)
    look = lambda: (reader.collect([('1', 7, '/w', 5), ('2', 0, '/w', 5)]), reader.now)[1]
    assert look()['1', 5][0] == '새 대화' and look()['2', 5] == ('', {})
    with sqlite3.connect(tmp_path / 'conversation_summaries.db') as db:
        db.execute('create table conversation_summaries (conversation_id text primary key, title text)')
        db.execute('insert into conversation_summaries values (?, ?), (?, ?)', (ID, '표 고치기', 'other', ''))
    title, turn = look()['1', 5]
    assert title == '표 고치기' and turn['said'] == '고쳤습니다.'
    (tmp_path / 'conversation_summaries.db').write_bytes(b'half written, not a database yet')
    assert look()['1', 5][0] == '표 고치기'


def test_a_remote_sessions_progress_is_mirrored_until_it_ends():
    conn = agents.AgentConn('office', 'Office', SimpleNamespace())
    conn.update_from({'type': 'spawned', 'id': '1'})
    conn.update_from({'type': 'progress', 'progress': {'1': {'said': '끝났습니다.'}, '9': {'said': '모르는 세션'}}})
    registry = agents.AgentRegistry(); registry._agents['office'] = conn
    assert registry.mirror_progress() == {'office:1': {'said': '끝났습니다.'}}
    conn.update_from({'type': 'removed', 'id': '1'})
    assert registry.mirror_progress() == {}
