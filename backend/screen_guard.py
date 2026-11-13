"""Run a program on a terminal of its own and keep the rows its repaints erase.

Claude Code repaints by erasing the visible rows in place: cursor home, then
"erase line, down one" for every row, then it draws the last screenful again.
Rows that were on screen but are not drawn again never reach tmux's history
(after an idle compaction its notice adds ~9 rows, so the ~9 rows at the top of
the screen vanish). The guard sits between the program and the tmux pane. It
holds such a repaint until the program pauses, asks tmux what the screen shows,
finds where the repaint's first rows were on it, and scrolls the rows above
that into history before passing the repaint on.

Standalone and stdlib-only: run as `python -I screen_guard.py PROGRAM ARGS...`
(`backend/bin/claude` does that). Anything unexpected passes output through
unchanged, so the guard is never worse than no guard.
"""
import errno
import fcntl
import os
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time
import tty
import unicodedata

ERASE = b'\x1b[2K\x1b[1B'
ERASES = re.compile(rb'(?:\x1b\[2K\x1b\[1B)*')
QUIET = 0.03        # a repaint is complete once output pauses this long
LONGEST_HOLD = 0.3  # never hold output longer than this
DRAIN = 0.2         # after the program exits, read what it left this long


def repaint_at(buf, rows):
    """(index, complete) of the first full-screen erase in buf.

    complete is False when buf ends inside what may still become one; the
    caller then waits for more output before passing it on."""
    need = max(2, rows // 2)
    start = 0
    while True:
        i = buf.find(b'\x1b[H', start)
        if i < 0:
            break
        end = ERASES.match(buf, i + 3).end()
        if (end - i - 3) // len(ERASE) >= need:
            return i, True
        if ERASE.startswith(buf[end:]):
            return i, False
        start = i + 3
    for prefix in (b'\x1b[', b'\x1b'):
        if buf.endswith(prefix):
            return len(buf) - len(prefix), False
    return -1, False


def _width(ch):
    if unicodedata.combining(ch):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1


TOKEN = re.compile(r'\x1b\[([0-9;?<>=!]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?'
                   r'|\x1b[()*+].|\x1b.|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f\x1b]+', re.S)


def drawn_rows(data, rows, cols):
    """The rows `data` draws from the top of a blank screen, in order.

    Rows it scrolls off the top come first. Only text and cursor placement are
    followed; colours and modes are ignored."""
    grid = [[' '] * cols for _ in range(rows)]
    gone = []
    row = col = 0
    saved = (0, 0)

    def down():
        nonlocal row
        if row == rows - 1:
            gone.append(grid.pop(0))
            grid.append([' '] * cols)
        else:
            row += 1

    for m in TOKEN.finditer(data.decode('utf-8', 'replace')):
        text = m.group(0)
        final = m.group(2)
        if final:
            params = m.group(1)
            if params and params[0] in '?<>=!':
                continue
            nums = [int(p) if p.isdigit() else 0 for p in params.split(';')]
            n = max(nums[0], 1)
            if final in 'Hf':
                row = min(max(nums[0], 1), rows) - 1
                col = min(max(nums[1] if len(nums) > 1 else 1, 1), cols) - 1
            elif final == 'A':
                row = max(row - n, 0)
            elif final == 'B':
                row = min(row + n, rows - 1)
            elif final == 'C':
                col = min(col + n, cols - 1)
            elif final == 'D':
                col = max(col - n, 0)
            elif final == 'G':
                col = min(n, cols) - 1
            elif final == 'd':
                row = min(n, rows) - 1
            elif final == 'E':
                row, col = min(row + n, rows - 1), 0
            elif final == 'F':
                row, col = max(row - n, 0), 0
            elif final == 'K':
                lo, hi = {0: (col, cols), 1: (0, col + 1)}.get(nums[0], (0, cols))
                grid[row][lo:hi] = [' '] * (hi - lo)
            elif final == 'J':
                if nums[0] == 0:
                    grid[row][col:] = [' '] * (cols - col)
                    for r in range(row + 1, rows):
                        grid[r] = [' '] * cols
                elif nums[0] == 1:
                    for r in range(row):
                        grid[r] = [' '] * cols
                    grid[row][:col + 1] = [' '] * (col + 1)
                else:
                    grid = [[' '] * cols for _ in range(rows)]
            elif final == 'X':
                grid[row][col:col + n] = [' '] * len(grid[row][col:col + n])
            continue
        if text in ('\x1b7', '\x1b8'):
            if text == '\x1b7':
                saved = (row, col)
            else:
                row, col = saved
            continue
        if text[0] == '\x1b':
            continue
        if text == '\r':
            col = 0
        elif text in '\n\x0b\x0c':
            down()
        elif text == '\b':
            col = max(col - 1, 0)
        elif text == '\t':
            col = min((col // 8 + 1) * 8, cols - 1)
        elif text[0] >= ' ' and text[0] != '\x7f':
            for ch in text:
                w = _width(ch)
                if not w:
                    continue
                if col + w > cols:  # col == cols is the pending wrap
                    col = 0
                    down()
                grid[row][col] = ch
                if w == 2:
                    grid[row][col + 1] = ''
                col += w
    return [''.join(r) for r in gone + grid]


def _norm(row):
    return ' '.join(row.split())


def lost_rows(old, new):
    """How many rows at the top of `old` a repaint drawing `new` erases for good.

    The repaint's rows are matched against the screen: if its first row is the
    screen's row k, the k rows above were never drawn again. No match (a fresh
    screen such as /compact's) loses every row that holds text."""
    old = [_norm(r) for r in old]
    new = [_norm(r) for r in new]
    end = max((i + 1 for i, r in enumerate(old) if r), default=0)
    # Two rows of text must agree, unless the screen holds only one.
    best, best_run = None, min(sum(map(bool, old)), 2) - 1
    for k in range(-(len(new) - 1), end):
        run = 0
        for i in range(max(0, k), min(end, len(new) + k)):
            if old[i] != new[i - k]:
                break
            run += bool(old[i])
        # Repeated rows (table borders) can align twice; keep the larger loss.
        if run > best_run or (run == best_run and best is not None and k > best):
            best, best_run = k, run
    if best is None:
        return end
    return max(best, 0)


def _size(fd):
    try:
        rows, cols = struct.unpack('hhhh', fcntl.ioctl(fd, termios.TIOCGWINSZ, b'\0' * 8))[:2]
        if rows > 0 and cols > 0:
            return rows, cols
    except OSError:
        pass
    return 24, 80


def _screen():
    pane = os.environ.get('TMUX_PANE')
    if not pane:
        return None
    try:
        out = subprocess.run(['tmux', 'capture-pane', '-p', '-t', pane], capture_output=True,
                             timeout=1, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    return out.decode('utf-8', 'replace').split('\n')


def _write(fd, data):
    view = memoryview(data)
    while view:
        try:
            view = view[os.write(fd, view):]
        except InterruptedError:
            continue
        except BlockingIOError:
            select.select([], [fd], [])


class Filter:
    """Passes output on, holding back each full-screen repaint until it is complete."""

    def __init__(self, out, size, screen=_screen):
        self.out, self.size, self.screen = out, size, screen
        self.pending = b''
        self.holding = False
        self.hold_from = self.last = 0.0

    def deadline(self):
        if not self.pending:
            return None
        if self.holding:
            return min(self.last + QUIET, self.hold_from + LONGEST_HOLD)
        return self.last + QUIET

    def feed(self, data, now):
        self.pending += data
        self.last = now
        self.pump(now)

    def pump(self, now):
        while self.pending:
            rows = self.size()[0]
            if self.holding:
                due = self.deadline()
                if now < due:
                    return
                held = self.pending
                # A second repaint in the same burst is handled on its own, once
                # tmux has shown the first.
                j, whole = repaint_at(held[3:], rows)
                cut = j + 3 if j >= 0 and whole else len(held)
                first, self.pending = held[:cut], held[cut:]
                self.out(self.keep(first) + first)
                self.holding = bool(self.pending)
                self.hold_from = self.last = now
                if self.holding:
                    return
                continue
            i, complete = repaint_at(self.pending, rows)
            if i < 0:
                self.out(self.pending)
                self.pending = b''
                return
            if i:
                self.out(self.pending[:i])
                self.pending = self.pending[i:]
            if complete:
                self.holding = True
                self.hold_from = now
                return
            if now < self.last + QUIET:
                return
            # It never became a repaint; pass it on.
            self.out(self.pending)
            self.pending = b''

    def flush(self):
        if self.pending:
            self.out(self.pending)
            self.pending = b''
        self.holding = False

    def keep(self, repaint):
        """Scroll the rows the repaint would erase for good into history."""
        try:
            rows, cols = self.size()
            old = self.screen()
            if not old:
                return b''
            k = lost_rows(old[:rows], drawn_rows(repaint, rows, cols))
        except Exception:  # never let the guard lose output
            return b''
        return b'\x1b[%d;1H' % rows + b'\n' * k if k else b''


def _status(status):
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1


def main(argv):
    if not argv:
        sys.stderr.write('usage: screen_guard.py PROGRAM [ARGS...]\n')
        return 2
    program = argv[0]
    if not (os.isatty(0) and os.isatty(1)):
        os.execv(program, [os.path.basename(program)] + argv[1:])

    master, slave = os.openpty()
    outer = termios.tcgetattr(0)
    termios.tcsetattr(slave, termios.TCSANOW, outer)
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('hhhh', *_size(1), 0, 0))
    pid = os.fork()
    if pid == 0:
        try:
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            for fd in (0, 1, 2):
                os.dup2(slave, fd)
            os.close(master)
            if slave > 2:
                os.close(slave)
            # Python ignores SIGPIPE; an ignored signal stays ignored across exec.
            for sig in (signal.SIGPIPE, signal.SIGXFSZ):
                signal.signal(sig, signal.SIG_DFL)
            os.execv(program, [os.path.basename(program)] + argv[1:])
        except BaseException as e:
            os.write(2, ('%s: %s\n' % (program, e)).encode())
        os._exit(127)
    os.close(slave)

    wake_r, wake_w = os.pipe()
    for fd in (wake_r, wake_w, master):
        fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) | os.O_NONBLOCK)
    signal.set_wakeup_fd(wake_w)
    size = [_size(1)]

    def resized(*_):
        size[0] = _size(1)
        try:
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('hhhh', *size[0], 0, 0))
        except OSError:
            pass

    def forward(sig, _):
        try:
            os.kill(pid, sig)
        except OSError:
            pass

    signal.signal(signal.SIGWINCH, resized)
    signal.signal(signal.SIGCHLD, lambda *_: None)
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT, signal.SIGQUIT):
        signal.signal(sig, forward)

    pane_gone = []

    def emit(data):
        if not pane_gone:
            try:
                _write(1, data)
            except OSError:
                pane_gone.append(True)
                forward(signal.SIGHUP, None)

    filt = Filter(emit, lambda: size[0])
    tty.setraw(0)
    typed = b''
    status = None
    drain_until = None
    stdin_open = True
    try:
        while True:
            now = time.monotonic()
            due = filt.deadline()
            if drain_until is not None:
                due = drain_until if due is None else min(due, drain_until)
            timeout = None if due is None else max(0.0, due - now)
            readers = [master, wake_r] + ([0] if stdin_open else [])
            try:
                ready, writable, _ = select.select(readers, [master] if typed else [], [], timeout)
            except InterruptedError:
                continue
            now = time.monotonic()
            if wake_r in ready:
                try:
                    os.read(wake_r, 4096)
                except BlockingIOError:
                    pass
            if master in ready:
                try:
                    data = os.read(master, 65536)
                except BlockingIOError:
                    data = None
                except OSError as e:
                    if e.errno != errno.EIO:
                        raise
                    data = b''
                if data == b'':
                    break  # nothing holds the terminal any more
                if data:
                    filt.feed(data, now)
            if 0 in ready:
                try:
                    data = os.read(0, 65536)
                except OSError:
                    data = b''
                if data:
                    typed += data
                else:
                    stdin_open = False  # the pane is gone
                    forward(signal.SIGHUP, None)
            if typed and master in writable:
                try:
                    typed = typed[os.write(master, typed):]
                except BlockingIOError:
                    pass
                except OSError:
                    typed = b''
            filt.pump(now)
            if status is None:
                try:
                    done, code = os.waitpid(pid, os.WNOHANG | os.WUNTRACED)
                except ChildProcessError:
                    done, code = pid, 0
                if done and os.WIFSTOPPED(code):
                    # Ctrl+Z inside: stop here too, so the shell gets the terminal back.
                    filt.flush()
                    termios.tcsetattr(0, termios.TCSADRAIN, outer)
                    os.kill(os.getpid(), signal.SIGSTOP)
                    tty.setraw(0)
                    resized()
                    os.killpg(os.getpgid(pid), signal.SIGCONT)
                elif done:
                    status = code
                    drain_until = now + DRAIN
            if drain_until is not None and now >= drain_until:
                break
    finally:
        filt.flush()
        try:
            termios.tcsetattr(0, termios.TCSADRAIN, outer)
        except termios.error:
            pass  # the pane is gone
    if status is None:
        try:
            status = os.waitpid(pid, 0)[1]
        except ChildProcessError:
            status = 0
    return _status(status)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
