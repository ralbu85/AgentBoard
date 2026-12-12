"""What a LaTeX compile reported, read from its .log: errors, and warnings that
point at a line (an undefined reference or citation, a command used wrongly),
each with the file TeX was reading. TeX writes `(` and a file's name when it
starts reading a file and `)` when it is done, so the file is followed through
the parentheses; lines TeX broke at 79 bytes are joined first."""
import re
from dataclasses import dataclass

WRAP = 79   # TeX's max_print_line
_FILE = re.compile(r'"?((?:[A-Za-z]:)?(?:\.{1,2})?/[^\s()"]*)')   # a path: TeX prints ./name.tex for the project's own
_LINE_ERROR = re.compile(r'^((?:\.{0,2}/|[A-Za-z]:)?[^\s:()]*\.[A-Za-z]+):(\d+): (.+)')   # -file-line-error
_CONTEXT = re.compile(r'^l\.(\d+) ?(.*)')
_WARNING = re.compile(r'^(?:LaTeX|Package ([\w-]+)|Class ([\w-]+)) Warning: (.*)')
_ON_LINE = re.compile(r'\s*on input line (\d+)\.?')
_KEY = re.compile(r"^(Reference|Citation) [`'‘]([^'’]+)['’] on page \S+ undefined")
_COMMAND = re.compile(r'\\[A-Za-z@]+\*?|\\.')
_ENVIRONMENT = re.compile(r'Environment (\S+) undefined')
_SCAN = 30   # lines after `! …` to look for its `l.<n>`


@dataclass
class Issue:
    file: str       # as TeX named it, from where it ran
    line: int       # from 1, in the file as that compile read it
    severity: str   # 'error' or 'warning'
    message: str
    token: str = ''   # what on the line it is about, when known


def unwrap(data: bytes) -> list[str]:
    lines: list[str] = []
    full = False
    for raw in data.split(b'\n'):
        raw = raw.rstrip(b'\r')
        text = raw.decode('utf-8', 'replace')
        if full and lines:
            lines[-1] += text
        else:
            lines.append(text)
        full = len(raw) == WRAP
    return lines


def _error(message: str, context: str) -> tuple[str, str]:
    """A Korean message for the errors people meet most, and the token on the line."""
    if message.startswith('Undefined control sequence'):
        commands = _COMMAND.findall(context)
        token = commands[-1] if commands else ''
        return (f'정의되지 않은 명령: {token}' if token else '정의되지 않은 명령'), token
    env = _ENVIRONMENT.search(message)
    if env:
        return f'정의되지 않은 환경: {env[1]}', env[1]
    if 'ended by \\end{' in message:
        m = re.search(r'\\begin\{([^}]*)\} on input line (\d+) ended by \\end\{([^}]*)\}', message)
        if m:
            return f'\\end{{{m[3]}}}: 열린 환경은 {m[2]}행의 \\begin{{{m[1]}}}입니다', m[3]
    return message.removeprefix('LaTeX Error: '), ''


def parse(data: bytes) -> list[Issue]:
    lines = unwrap(data)
    stack: list[str | None] = []   # what each open parenthesis is: a file, or None
    issues: list[Issue] = []
    seen: set[tuple[str, int, str]] = set()

    def current() -> str | None:
        return next((f for f in reversed(stack) if f), None)

    def add(issue: Issue):
        key = (issue.file, issue.line, issue.message)
        if key not in seen:
            seen.add(key)
            issues.append(issue)

    i = 0
    while i < len(lines):
        line = lines[i]
        located = _LINE_ERROR.match(line)
        if line.startswith('! ') or located:
            message = located[3] if located else line[2:].strip()
            number, context = (int(located[2]), '') if located else (None, '')
            for k in range(i + 1, min(i + _SCAN, len(lines))):
                if lines[k].startswith('! '):
                    break
                m = _CONTEXT.match(lines[k])
                if m:
                    number, context, i = number or int(m[1]), m[2], k + 1   # the line after holds the rest of it
                    break
            text, token = _error(message, context)
            file = located[1] if located else current()
            if number and file:
                add(Issue(file, number, 'error', text, token))
            i += 1
            continue
        warning = _WARNING.match(line)
        if warning:
            package = warning[1] or warning[2]
            message, k = warning[3].strip(), i + 1
            # A package continues its message on lines that start with its name in parentheses.
            while package and k < len(lines) and lines[k].startswith(f'({package})'):
                message += ' ' + lines[k][len(package) + 2:].strip()
                k += 1
            on = _ON_LINE.search(message)
            file = current()
            if on and file:
                key = _KEY.match(message)
                if key:
                    text = f"정의되지 않은 {'참조' if key[1] == 'Reference' else '인용'}: {key[2]}"
                    add(Issue(file, int(on[1]), 'warning', text, key[2]))
                else:
                    add(Issue(file, int(on[1]), 'warning', _ON_LINE.sub('', message).rstrip('.') + '.'))
            i = k
            continue
        for m in re.finditer(r'[()]', line):
            if m[0] == '(':
                path = _FILE.match(line, m.end())
                stack.append(path[1] if path else None)
            elif stack:
                stack.pop()
        i += 1
    return issues
