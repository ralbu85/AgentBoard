"""screen_guard keeps the rows a full-screen repaint erases; private tmux sockets only."""
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import time

import pytest

from backend import screen_guard as guard
from backend import tmux

ERASE = b'\x1b[2K\x1b[1B'
GUARD = Path(guard.__file__).resolve()


def repaint(rows, lines):
    """What Claude Code writes: home, erase every row in place, draw the screenful."""
    return b'\x1b[H' + ERASE * rows + b'\x1b[H' + b'\r\r\n'.join(l.encode() for l in lines)


def test_repaint_start_is_found_whole_or_waited_for():
    assert guard.repaint_at(b'abc' + repaint(40, ['x']), 40) == (3, True)
    assert guard.repaint_at(b'abc\x1b[H' + ERASE * 5, 40) == (3, False)    # more may follow
    assert guard.repaint_at(b'abc\x1b[H\x1b[2', 40) == (3, False)
    assert guard.repaint_at(b'abc\x1b[', 40) == (3, False)
    assert guard.repaint_at(b'\x1b[H' + ERASE * 5 + b'text', 40) == (-1, False)
    assert guard.repaint_at(b'\x1b[Hhome\x1b[2K\x1b[1A', 40) == (-1, False)  # Ink's own redraw


def test_drawn_rows_follow_text_and_cursor_moves():
    data = repaint(4, ['a\x1b[5Gb', '\x1b[1m표\x1b[22m|', 'abcdef']) + b'\x1b[2;1H\x1b[2K'
    assert [r.rstrip() for r in guard.drawn_rows(data, 4, 4)] == ['a  b', '', 'abcd', 'ef']
    tall = repaint(3, ['1', '2', '3', '4', '5'])
    assert [r.strip() for r in guard.drawn_rows(tall, 3, 10)] == ['1', '2', '3', '4', '5']


def test_rows_lost_are_those_above_the_repaints_first_row():
    screen = [f'line {i}' for i in range(30)] + ['', '──', '❯', '──', '']
    # Idle compaction: its notice pushes the tail down by 4 rows.
    after = screen[4:31] + ['note 1', 'note 2', 'note 3', 'note 4'] + screen[31:]
    assert guard.lost_rows(screen, after) == 4
    assert guard.lost_rows(screen, screen) == 0
    # A taller repaint starts above the screen: nothing on it is lost.
    assert guard.lost_rows(screen, ['older'] * 5 + screen) == 0
    # A fresh screen (/compact, /clear): every row holding text.
    assert guard.lost_rows(screen, ['Claude Code', '', 'compacted']) == 34
    assert guard.lost_rows(['', ''], ['x']) == 0
    borders = ['┌─┐', '│a│', '├─┤', '│b│', '├─┤', '│c│', '└─┘']
    assert guard.lost_rows(borders, borders[2:]) == 2


class Fake:
    def __init__(self):
        self.out = []

    def __call__(self, data):
        self.out.append(data)


def test_filter_holds_a_repaint_until_output_pauses_and_scrolls_the_lost_rows():
    out = Fake()
    old = ['old 1', 'old 2', 'old 3', 'old 4']
    filt = guard.Filter(out, lambda: (4, 10), screen=lambda: old)
    filt.feed(b'before', 0.0)
    body = repaint(4, ['old 3', 'old 4', 'new 1', 'new 2'])
    filt.feed(body[:20], 0.0)
    filt.feed(body[20:], 0.01)
    assert out.out == [b'before']
    filt.pump(0.02)
    assert out.out == [b'before']          # still within the quiet window
    filt.pump(0.05)
    assert out.out == [b'before', b'\x1b[4;1H\n\n' + body]
    filt.feed(b'\x1b[', 0.1)
    filt.pump(0.2)
    assert out.out[-1] == b'\x1b['         # never became a repaint


def test_filter_passes_a_repaint_on_when_the_screen_cannot_be_read():
    out = Fake()
    filt = guard.Filter(out, lambda: (4, 10), screen=lambda: None)
    filt.feed(repaint(4, ['x']), 0.0)
    filt.pump(1.0)
    assert out.out == [repaint(4, ['x'])]


@pytest.fixture
def private_tmux():
    if not shutil.which('tmux'):
        pytest.skip('tmux is required')
    with tempfile.TemporaryDirectory(prefix='ab-guard-test-') as directory:
        root = Path(directory)
        env = {k: v for k, v in os.environ.items() if k not in ('TMUX', 'TMUX_PANE', 'AGENTBOARD_SESSION')}

        def run(*args):
            return subprocess.run(['tmux', '-S', str(root/'sock'), '-f', '/dev/null', *args],
                                  env=env, capture_output=True, text=True, check=True).stdout
        try:
            yield root, run
        finally:
            subprocess.run(['tmux', '-S', str(root/'sock'), 'kill-server'], env=env, capture_output=True)


def wait_for(predicate, what):
    for _ in range(200):
        if predicate():
            return
        time.sleep(.025)
    raise AssertionError(what)


FAKE_AGENT = r'''
import os, sys, time
rows = 20
lines = ['L%02d' % i for i in range(1, 41)]
sys.stdout.write('\r\n'.join(lines) + '\r\n'); sys.stdout.flush()
time.sleep(.5)
tail = (lines + ['N1', 'N2', 'N3', 'N4', 'N5'])[-rows:]
sys.stdout.write('\x1b[H' + '\x1b[2K\x1b[1B' * rows + '\x1b[H' + '\r\r\n'.join(tail[:-1]) + '\r\r\n' + tail[-1])
sys.stdout.flush()
open(sys.argv[1], 'w').close()
time.sleep(60)
'''


@pytest.mark.parametrize('guarded', [False, True])
def test_a_repaint_in_a_real_pane_keeps_every_row_only_behind_the_guard(private_tmux, guarded):
    root, run = private_tmux
    (root/'agent.py').write_text(FAKE_AGENT)
    done = root/'done'
    cmd = [sys.executable, '-I', str(root/'agent.py'), str(done)]
    if guarded:
        cmd = [sys.executable, '-I', str(GUARD)] + cmd
    run('new-session', '-d', '-s', 'g', '-x', '60', '-y', '20', shlex.join(cmd))
    wait_for(done.exists, 'the fake agent never repainted')
    time.sleep(.3)
    text = run('capture-pane', '-p', '-S', '-', '-t', 'g').split('\n')
    seen = {f'L{i:02d}': text.count(f'L{i:02d}') for i in range(1, 41)}
    lost = [k for k, v in seen.items() if v == 0]
    if guarded:
        assert not lost and set(seen.values()) == {1}
        assert text.index('L40') < text.index('N1')
    else:
        assert lost == ['L22', 'L23', 'L24', 'L25']   # what Claude Code loses today


def test_claude_in_a_session_runs_behind_the_guard_only_on_its_terminal(private_tmux):
    root, run = private_tmux
    fake = root/'real'
    fake.mkdir()
    (fake/'claude').write_text('#!/bin/bash\n'
                               'tr "\\0" " " < /proc/$PPID/cmdline > "$1"; echo >> "$1"\n'
                               'echo "args:$*" >> "$1"\n'
                               'sleep 60\n')
    (fake/'claude').chmod(0o755)
    env = tmux.session_env().replace('"$PATH"', shlex.quote(str(fake)) + ':"$PATH"')

    def shell(line):
        # An interactive shell runs each command as its own job, as in a session.
        return 'bash --noprofile --norc -c ' + shlex.quote(env + 'set -m; ' + line + '; sleep 60')
    run('new-session', '-d', '-s', 'c', '-x', '80', '-y', '20', shell('claude ' + shlex.quote(str(root/'tty')) + ' x'))
    wait_for(lambda: (root/'tty').exists() and 'args:' in (root/'tty').read_text(), 'claude never ran')
    parent, args = (root/'tty').read_text().splitlines()
    assert parent.split()[0] == tmux.GUARD_NAME and parent.split()[2] == str(GUARD)
    assert args == 'args:' + str(root/'tty') + ' x'
    assert run('display-message', '-p', '-t', 'c', '#{pane_current_command}').strip() == tmux.GUARD_NAME
    # Not on the terminal (a pipe, as in a script): the real program, unwrapped.
    run('new-session', '-d', '-s', 'p', '-x', '80', '-y', '20', shell('echo | claude ' + shlex.quote(str(root/'pipe')) + ' | cat'))
    wait_for(lambda: (root/'pipe').exists() and 'args:' in (root/'pipe').read_text(), 'piped claude never ran')
    assert tmux.GUARD_NAME not in (root/'pipe').read_text()


@pytest.mark.skipif(not shutil.which('script'), reason='needs script(1) for a terminal')
def test_wrapper_keeps_arguments_and_drops_only_a_marker_from_outside_the_pane(tmp_path):
    """A child-session marker stops Claude Code saving its transcript (the 대화 view)."""
    wrapper = GUARD.parent / 'bin' / 'claude'
    real = tmp_path / 'bin'
    real.mkdir()
    (real / 'claude').write_text('#!/bin/sh\nexit 0\n')
    python = tmp_path / 'python'
    python.write_text('#!/bin/sh\nshift 3\nprintf "args=%s|" "$@"\necho "marker=${CLAUDE_CODE_CHILD_SESSION:-none}"\n')
    for path in (real / 'claude', python):
        path.chmod(0o755)
    outsider = subprocess.Popen(['sleep', '30'])
    try:
        def run(claude_pid):
            env = {'PATH': f'{wrapper.parent}:{real}:/usr/bin:/bin', 'TMUX_PANE': '%9', 'AGENTBOARD_PYTHON': str(python),
                   'CLAUDE_CODE_CHILD_SESSION': '1', 'CLAUDE_PID': str(claude_pid), 'HOME': str(tmp_path)}
            command = shlex.join([str(wrapper), '--model', 'two words'])
            out = subprocess.run(['script', '-qec', command, '/dev/null'], env=env, capture_output=True, text=True, timeout=20).stdout
            return out.replace('\r', '').strip()
        assert run(outsider.pid) == 'args=--model|args=two words|marker=none'
        assert run(os.getpid()) == 'args=--model|args=two words|marker=1'   # a real parent keeps it
    finally:
        outsider.kill()
