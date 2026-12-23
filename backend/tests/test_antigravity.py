import json
import sqlite3
from pathlib import Path

from backend import antigravity as a, conversations as c, task_titles as t

ID = '11111111-2222-3333-4444-555555555555'


def varint(n):
    out = bytearray()
    while True:
        out.append(n & 0x7f | (0x80 if n > 0x7f else 0))
        n >>= 7
        if not n:
            return bytes(out)


def msg(*fields):
    """A protobuf message: ints are varints, lists nested messages, str/bytes strings."""
    out = b''
    for number, value in fields:
        if isinstance(value, int):
            out += varint(number << 3) + varint(value)
            continue
        value = msg(*value) if isinstance(value, list) else value.encode() if isinstance(value, str) else value
        out += varint(number << 3 | 2) + varint(len(value)) + value
    return out


def call(id, name, args):
    return [(1, id), (2, name), (3, json.dumps(args))]


def user(text):
    return a.USER, 3, [(19, [(2, text)])]


def response(text='', calls=(), status=3):
    return a.RESPONSE, status, [(20, [(1, text), (3, 'private reasoning'), (8, text), *[(7, c) for c in calls]])]


def tool(id, name, args, output, status=3):
    return a.TOOL, status, [(5, [(4, call(id, name, args))]), (140, [(2, [(1, output)])])]


def conversation(folder, steps, identity=ID, cwd='/work/프로젝트 1'):
    folder.mkdir(parents=True, exist_ok=True)
    path = folder/f'{identity}.db'
    db = sqlite3.connect(path)
    db.execute('create table trajectory_meta (trajectory_id text, cascade_id text, trajectory_type integer, source integer)')
    db.execute('create table trajectory_metadata_blob (id text, data blob)')
    db.execute('create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)')
    db.execute('insert into trajectory_meta values (?, ?, 4, 17)', ('t', identity))
    db.execute('insert into trajectory_metadata_blob values (?, ?)',
               ('main', msg((1, [(1, Path(cwd).as_uri())]), (2, [(1, 1796508729)]))))
    db.commit()
    db.close()
    add(path, steps)
    return path


def add(path, steps, start=None):
    db = sqlite3.connect(path)
    first = db.execute('select coalesce(max(idx) + 1, 0) from steps').fetchone()[0] if start is None else start
    for idx, (kind, status, fields) in enumerate(steps, first):
        # Field 5 holds the step's time and, for a tool step, its call.
        meta = [(1, [(1, 1796508729 + idx)])] + [part for number, value in fields if number == 5 for part in value]
        payload = msg((1, kind), (4, status), (5, meta), *[(n, v) for n, v in fields if n != 5])
        db.execute('insert or replace into steps values (?, ?, ?, ?)', (idx, kind, status, payload))
    db.commit()
    db.close()


def test_steps_show_messages_and_one_line_tool_runs_but_never_reasoning(tmp_path):
    path = conversation(tmp_path, [
        user('목록을 보여줘'),
        response(calls=[call('c1', 'run_command', {'CommandLine': 'ls', 'toolSummary': 'List'})]),
        tool('c1', 'run_command', {'CommandLine': 'ls'}, 'Command exited with code 0.\n\nCommand output:\na.txt\r\n'),
        response(calls=[call('c2', 'run_command', {'CommandLine': 'cat missing'})]),
        tool('c2', 'run_command', {'CommandLine': 'cat missing'}, 'Command exited with code 1.\n'),
        response('# 결과\n\n| a | b |\n|---|---|\n| 1 | 2 |'),
        (a.COMPACT, 3, [(30, [(5, 'summary')])]),
    ])
    page = c.transcript(path, 'antigravity')
    kinds = [(e['kind'], e.get('role') or e.get('name') or e.get('tool')) for e in page['entries']]
    assert kinds == [('message', 'user'), ('tool', 'run_command'), ('result', 'c1'), ('tool', 'run_command'),
                     ('result', 'c2'), ('message', 'assistant'), ('compact', None)]
    assert page['entries'][1]['summary'] == 'List'      # the agent's own words for the run
    assert [e['error'] for e in page['entries'] if e['kind'] == 'result'] == [False, True]
    assert page['entries'][5]['text'].startswith('# 결과\n\n| a | b |')
    assert page['before'] is None and page['end'] == 7
    assert 'private reasoning' not in json.dumps(page, ensure_ascii=False)


def test_a_step_still_being_written_is_read_again(tmp_path):
    path = conversation(tmp_path, [user('실행'), response(calls=[call('c1', 'run_command', {'CommandLine': 'sleep 9'})]),
                                   tool('c1', 'run_command', {'CommandLine': 'sleep 9'}, '', status=2)])
    page = c.transcript(path, 'antigravity')
    assert [e['kind'] for e in page['entries']] == ['message', 'tool'] and page['end'] == 2
    assert c.transcript(path, 'antigravity', after=page['end'])['entries'] == []
    add(path, [tool('c1', 'run_command', {'CommandLine': 'sleep 9'}, 'Command exited with code 0.'),
               response('끝났습니다', status=8)], start=2)
    newer = c.transcript(path, 'antigravity', after=page['end'])
    assert [e['kind'] for e in newer['entries']] == ['result', 'message'] and newer['end'] == 3
    add(path, [response('끝났습니다. 자세히', status=3)], start=3)
    last = c.transcript(path, 'antigravity', after=newer['end'])
    # The streamed answer comes back under the same id, replacing the partial one.
    assert [(e['id'], e['text']) for e in last['entries']] == [('3:0', '끝났습니다. 자세히')] and last['end'] == 4
    assert c.transcript(path, 'antigravity', after=99)['reset'] is True


def test_older_pages_follow_step_numbers(tmp_path):
    path = conversation(tmp_path, [step for i in range(30) for step in (user(f'q{i}'), response(f'a{i}'))])
    page = c.transcript(path, 'antigravity', limit=4)
    assert [e['text'] for e in page['entries']] == ['q28', 'a28', 'q29', 'a29'] and page['before'] == 56
    older = c.transcript(path, 'antigravity', before=page['before'], limit=4)
    assert [e['text'] for e in older['entries']] == ['q26', 'a26', 'q27', 'a27'] and older['end'] is None


def test_tool_detail_reads_input_and_output_when_opened(tmp_path):
    path = conversation(tmp_path, [user('x'), response(calls=[call('c1', 'run_command', {'CommandLine': 'cat missing'})]),
                                   tool('c1', 'run_command', {'CommandLine': 'cat missing'}, 'Command exited with code 1.\r\nno file\r\n')])
    detail = c.tool_detail(path, 'antigravity', 1, 'c1')
    assert json.loads(detail['input']) == {'CommandLine': 'cat missing'}
    assert detail == {**detail, 'output': 'Command exited with code 1.\nno file\n', 'error': True, 'done': True}
    assert c.tool_detail(path, 'antigravity', 9, 'c1') is None


def test_inventory_and_metadata_use_the_workspace_folder(tmp_path, monkeypatch):
    root = tmp_path/'conversations'
    conversation(root, [user('a')])
    conversation(root, [user('b')], identity='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', cwd='/other')
    (root/'not-a-conversation.db').write_bytes(b'junk')
    monkeypatch.setattr(c, 'ROOTS', {'antigravity': root})
    found = c.inventory('/work/프로젝트 1')
    assert list(found) == ['antigravity:'+ID] and found['antigravity:'+ID][1]['provider'] == 'antigravity'


def test_agy_is_bound_to_the_conversation_it_holds_a_presence_lock_for(tmp_path, monkeypatch):
    root = tmp_path/'antigravity/conversations'
    presence = tmp_path/'antigravity/presence'; presence.mkdir(parents=True)
    path = conversation(root, [user('a')])
    other = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    conversation(root, [user('b')], identity=other)
    process = tmp_path/'123'; (process/'fd').mkdir(parents=True)
    monkeypatch.setattr(t.conversations, 'ROOTS', {'antigravity': root})
    monkeypatch.setattr(t, 'nearest_agents', lambda _: [(process, 'antigravity', '123:456')])
    # An open conversation file alone isn't the one on screen: /clear keeps the old one open.
    (process/'fd/3').symlink_to(root/f'{other}.db')
    assert t.exact_source(123, '/work/프로젝트 1') is None
    (process/'fd/4').symlink_to(presence/f'{ID}.lock')
    assert t.exact_source(123, '/work/프로젝트 1') == (path, 'antigravity', '123:456')
    assert t.exact_source(123, '/elsewhere') is None
    (process/'fd/5').symlink_to(presence/f'{other}.lock')
    assert t.exact_source(123, '/work/프로젝트 1') is None


def test_agy_is_recognised_by_its_executable():
    assert [c.provider_of(name) for name in ('/root/.local/bin/agy', 'antigravity', 'claude', 'codex', 'bash', 'agy-helper')] == \
        ['antigravity', 'antigravity', 'claude', 'codex', '', '']


def test_a_step_that_cannot_be_read_leaves_the_rest_of_the_page(tmp_path):
    run = call('t1', 'run_command', {'CommandLine': 'ls'})
    path = conversation(tmp_path, [user('보기'), response('', [run]), tool('t1', 'run_command', {}, 'ok'), response('끝')])
    for damaged in (b'\xff' * 30, b'', msg((5, 7), (20, 'x'), (140, 3))):
        with sqlite3.connect(path) as db:
            db.execute('update steps set step_payload = ? where idx in (1, 2)', (damaged,))
        assert [e.get('text') for e in c.transcript(path, 'antigravity')['entries']] == ['보기', '끝']
