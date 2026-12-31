from types import SimpleNamespace
from backend import streamer
from backend.state_detector import activity_signature


def machine(monkeypatch):
    now = [0.0]
    events = []
    monkeypatch.setattr(streamer._time, 'monotonic', lambda: now[0])
    monkeypatch.setattr(streamer, 'broadcast', events.append)
    monkeypatch.setattr(streamer, '_state_samples', {})
    monkeypatch.setattr(streamer, '_pending_state', {})
    session = SimpleNamespace(ai_state='idle', process='codex', completion_id='', submission_id='')
    def observe(t, text):
        now[0] = t
        streamer._detect_state('test', session, text, 0)
    return session, events, observe


def test_short_redraw_and_busy_flicker_do_not_start_work(monkeypatch):
    session, events, observe = machine(monkeypatch)
    observe(0, 'esc to interrupt')
    observe(.2, 'Done\n›')
    observe(2, 'Done\n›')
    assert session.ai_state == 'idle'
    assert not events


def test_same_completion_is_identified_once_and_new_submission_is_distinct(monkeypatch):
    session, events, observe = machine(monkeypatch)
    observe(0, 'esc to interrupt'); observe(.7, 'esc to interrupt')
    assert session.ai_state == 'working'
    observe(1, 'Answer\n›'); observe(3.1, 'Answer\n›')
    first = session.completion_id
    assert first and session.ai_state == 'idle'
    observe(4, 'esc to interrupt'); observe(4.7, 'esc to interrupt')
    observe(5, 'Answer\n›'); observe(7.1, 'Answer\n›')
    assert session.completion_id == first
    session.submission_id = 'new-user-turn'
    observe(8, 'esc to interrupt'); observe(8.7, 'esc to interrupt')
    observe(9, 'Answer\n›'); observe(11.1, 'Answer\n›')
    assert session.completion_id != first
    assert [e['state'] for e in events if e['type'] == 'aiState'] == ['working','idle','working','idle','working','idle']


def test_plain_streaming_requires_sustained_activity_and_completion_requires_quiet(monkeypatch):
    session, events, observe = machine(monkeypatch)
    observe(0, 'output 0'); observe(1, 'output 1'); observe(2, 'output 2')
    assert session.ai_state == 'idle'
    observe(3.1, 'output 3')
    assert session.ai_state == 'working'
    observe(4, 'output 3'); observe(5.2, 'output 3')
    assert session.ai_state == 'working'
    observe(7.3, 'output 3')
    assert session.ai_state == 'idle'


def test_initial_stable_capture_does_not_generate_completion(monkeypatch):
    session, events, observe = machine(monkeypatch)
    session.ai_state = None
    observe(0, 'Existing completed output')
    observe(3, 'Existing completed output')
    assert session.ai_state == 'idle'
    assert not session.completion_id
    assert [e['state'] for e in events if e['type'] == 'aiState'] == ['idle']


def test_color_cursor_and_rewrap_are_not_new_activity():
    assert activity_signature('\x1b[32mAnswer\x1b[0m\ntext\x1b[2;3H') == activity_signature('Answer text')


def test_polling_follows_secondary_activity_and_pending_transition(monkeypatch):
    monkeypatch.setattr(streamer, 'get_active_session_ids', lambda: {'primary','secondary'})
    monkeypatch.setattr(streamer._time, 'monotonic', lambda: 100.0)
    monkeypatch.setattr(streamer, '_last_change_at', {'primary':0, 'secondary':99.8})
    monkeypatch.setattr(streamer, '_pending_state', {})
    assert streamer._active_sleep_for('primary') == .08
    streamer._last_change_at['secondary'] = 0
    assert streamer._active_sleep_for('primary') == .5
    streamer._pending_state['secondary'] = ('working', 99.9)
    assert streamer._active_sleep_for('primary') == .08


def test_immediate_capture_updates_state_and_wakes_polling(monkeypatch):
    import asyncio
    from backend.sessions import store
    session, events, observe = machine(monkeypatch)
    session.status = 'running'
    session.session_name = 'owned-fake'
    monkeypatch.setattr(store, 'get', lambda key: session)
    monkeypatch.setattr(streamer, '_last_change_at', {})
    monkeypatch.setattr(streamer, '_last_screen', {})
    monkeypatch.setattr(streamer, '_last_cursor', {})
    monkeypatch.setattr(streamer, '_last_state_check', {})
    async def capture(name):
        return 'Working (esc to interrupt)', None
    monkeypatch.setattr(streamer.tmux, 'capture_with_cursor', capture)
    observe(0, 'Working (esc to interrupt)')
    observe(.7, 'Working (esc to interrupt)')
    session.ai_state = 'idle'
    asyncio.run(streamer.poll_now('test'))
    assert 'test' in streamer._pending_state
    assert streamer._last_change_at['test'] == .7


def test_long_idle_redraw_never_creates_a_new_completion(monkeypatch):
    session, events, observe = machine(monkeypatch)
    session.completion_id = 'acknowledged-turn'
    for i in range(7200):
        observe(float(i), '\x1b[32mAnswer\x1b[0m\n›' if i % 2 else 'Answer\n›')
    assert session.ai_state == 'idle'
    assert session.completion_id == 'acknowledged-turn'
    assert not [e for e in events if e['type'] == 'aiState']


def test_a_key_in_a_session_at_rest_is_looked_for_at_once(monkeypatch):
    """It was looked at once a second, so a typed letter showed up to that long after it."""
    import asyncio
    looks = []

    async def main():
        monkeypatch.setattr(streamer, 'get_active_session_ids', lambda: looks.append(asyncio.get_running_loop().time()) or {'quiet'})
        monkeypatch.setattr(streamer, '_last_change_at', {'quiet': 0.0})
        monkeypatch.setattr(streamer, '_typed_at', {})
        monkeypatch.setattr(streamer, '_pending_state', {})
        monkeypatch.setattr(streamer, '_last_active_id', 'quiet')
        assert streamer._active_sleep_for('quiet') == 1.0
        loop = asyncio.create_task(streamer._poll_active())
        await asyncio.sleep(.2)   # the first look, and then it rests
        looks.clear()
        typed = asyncio.get_running_loop().time()
        await streamer.poll_now('quiet')
        await asyncio.sleep(.15)
        loop.cancel()
        assert looks and looks[0] - typed < .08
        assert streamer._active_sleep_for('quiet') == .08   # what it answers is followed closely

    asyncio.run(main())
