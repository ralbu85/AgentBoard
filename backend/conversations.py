"""Read exact agent transcripts. Never infer ownership from the newest file in cwd."""
from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import threading
from pathlib import Path

from . import antigravity, config

UUID = re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
CHUNK = 4 * 1024 * 1024
ROOTS = {'codex': Path.home() / '.codex/sessions', 'claude': Path.home() / '.claude/projects',
         'antigravity': antigravity.CONVERSATIONS}
FILES = {'codex': '**/*.jsonl', 'claude': '**/*.jsonl', 'antigravity': '*.db'}
STEPS = 200


def provider_of(executable: str):
    """Which agent a process is, from its executable's name."""
    name = os.path.basename(executable).lower()
    if 'codex' in name or 'claude' in name:
        return 'codex' if 'codex' in name else 'claude'
    return 'antigravity' if name == 'agy' or 'antigravity' in name else ''


def metadata(path: Path, provider: str):
    """Read only the bounded header; a transcript must identify itself and cwd."""
    if provider == 'antigravity':
        meta = antigravity.metadata(path)
        return {**meta, 'provider': provider} if meta and UUID.fullmatch(meta['id']) else None
    try:
        with path.open('rb') as stream:
            for _ in range(40):
                line = stream.readline(256 * 1024)
                if not line or not line.endswith(b'\n'):
                    break
                item = json.loads(line)
                if not isinstance(item, dict):
                    continue
                body = item.get('payload', {}) if provider == 'codex' else item
                if not isinstance(body, dict):
                    continue
                if provider == 'codex' and item.get('type') != 'session_meta':
                    continue
                identity = body.get('session_id') or body.get('id') if provider == 'codex' else body.get('sessionId')
                cwd = body.get('cwd')
                if isinstance(identity, str) and UUID.fullmatch(identity) and isinstance(cwd, str):
                    return {'id': identity, 'provider': provider, 'cwd': os.path.realpath(cwd),
                            'timestamp': str(body.get('timestamp', item.get('timestamp', '')))[:40]}
    except (OSError, ValueError, TypeError):
        pass
    return None


def inventory(cwd: str):
    result = {}
    expected = os.path.realpath(cwd)
    for provider, root in ROOTS.items():
        for path in root.glob(FILES[provider]):
            if 'subagents' in path.parts or path.is_symlink():
                continue
            resolved = path.resolve()
            if not resolved.is_relative_to(root.resolve()):
                continue
            meta = metadata(resolved, provider)
            if meta and meta['cwd'] == expected:
                # No filesystem path or prompt preview is exposed in the picker.
                key = provider + ':' + meta['id']
                if key not in result:
                    result[key] = (resolved, meta)
    return result


def process_tree(root_pid: int):
    """Closest processes first; nested agent tasks cannot override their parent."""
    children = {}
    for path in Path('/proc').glob('[0-9]*/stat'):
        try:
            fields = path.read_text().rsplit(')', 1)[1].split()
            children.setdefault(int(fields[1]), []).append(int(path.parent.name))
        except (OSError, ValueError, IndexError):
            pass
    queue = [(root_pid, 0)]
    for pid, depth in queue:
        if len(queue) < 1024:
            queue.extend((child, depth + 1) for child in children.get(pid, []))
    return queue


def process_identity(pid: int):
    try:
        return str(pid) + ':' + Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]
    except (OSError, IndexError):
        return ''


def agent_generation(pid: int):
    hits = {}
    for child, depth in process_tree(pid):
        try:
            first = Path(f'/proc/{child}/cmdline').read_bytes().split(b'\0')[0]
            if provider_of(first.decode(errors='replace')):
                identity = process_identity(child)
                if identity:
                    hits.setdefault(depth, []).append(identity)
        except OSError:
            pass
    return '|'.join(sorted(hits[min(hits)])) if hits else 'shell'


_identities: dict[str, str] = {}


def source_key(path: Path, provider: str):
    """`provider:id` of a transcript; a path's own id never changes."""
    key = _identities.get(str(path))
    if key is None:
        meta = metadata(path, provider)
        if not meta:
            return None
        if len(_identities) > 512:
            _identities.clear()
        key = _identities[str(path)] = provider + ':' + meta['id']
    return key


# What Claude Code writes into the user's turn on its own: the command a
# slash command ran, its output, shell-mode input and background notices.
TAGGED = re.compile(r'\s*<(command-name|local-command-stdout|local-command-caveat|bash-input|bash-stdout|bash-stderr|task-notification|system-reminder)>(.*?)</\1>', re.S)
CODEX_CONTEXT = ('<environment_context>', '<user_instructions>', '<INSTRUCTIONS>', '# AGENTS.md', '<turn_aborted>')
INTERRUPTED = re.compile(r'\s*\[Request interrupted by user( for tool use)?\]\s*')
ANSI = re.compile(r'\x1b\[[0-?]*[ -/]*[@-~]')
OUTPUT_LIMIT = 4000


def _place(path: str):
    """A long path by its end, where the name is: a line cut at its width kept only the front."""
    parts = path.split('/')
    return '…/' + '/'.join(parts[-2:]) if len(parts) > 4 else path


def _plan(value: dict):
    """A plan's update: how far it has come and the step under way ("2/4 · Run the benchmark")."""
    steps = next((v for v in value.values() if isinstance(v, list) and v
                  and all(isinstance(step, dict) and 'status' in step for step in v)), None)
    if not steps:
        return ''
    now = next((step for step in steps if step['status'] == 'in_progress'), {})
    title = next((now[key] for key in ('title', 'content', 'step') if isinstance(now.get(key), str)), '')
    return f"{sum(step['status'] in ('done', 'completed') for step in steps)}/{len(steps)}" + (f' · {title}' if title else '')


def _words(value):
    """The first words in a run's arguments, however deep they stand: a question put to the reader."""
    if isinstance(value, str):
        return value.strip()
    inside = value.values() if isinstance(value, dict) else value if isinstance(value, list) else ()
    return next((words for words in map(_words, inside) if words), '')


NAMES = ('file_path', 'path', 'notebook_path')
TELLING = ('description', 'toolsummary', 'command', 'cmd', 'commandline', *NAMES, 'pattern', 'query', 'url', 'prompt', 'skill')


def _run(name: str, value):
    """How a tool run shows: its tool and one line, what it is for in the agent's
    own words when it gave them, else what it acted on (its command, file, query or
    address). `file` is the whole path of the file it names; the line has only its end."""
    file = ''
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            pass
    if isinstance(value, dict):
        named = {str(key).lower(): item for key, item in value.items()}
        file = next((named[key].strip() for key in NAMES if isinstance(named.get(key), str)), '')
        for key in TELLING:
            said = [named[key]] if isinstance(named.get(key), str) else named.get(key)
            if isinstance(said, list) and all(isinstance(part, str) for part in said) and ''.join(said).strip():
                value = ' '.join(_place(part) if key in NAMES else part for part in said)
                break
        else:
            value = _plan(value) or _words(value)
    if isinstance(value, list):
        value = ' '.join(str(part) for part in value)
    text = ' '.join(str(value).split())
    return {'name': name, 'summary': text[:200] + ('…' if len(text) > 200 else ''), **({'file': file} if file else {})}


def _user_text(text: str, entry):
    """A user turn's text, with what Claude Code added shown as such."""
    if INTERRUPTED.fullmatch(text):
        return [entry(kind='notice', text='여기서 중단했습니다.')]
    found = list(TAGGED.finditer(text))
    if not found:
        return [entry(kind='message', role='user', text=text)] if text.strip() else []
    out = []
    for match in found:
        tag, body = match.group(1), match.group(2)
        if tag == 'command-name':
            args = re.search(r'<command-args>(.*?)</command-args>', text, re.S)
            out.append(entry(kind='command', text=(body.strip() + ' ' + (args.group(1).strip() if args else '')).strip()))
        elif tag == 'bash-input':
            out.append(entry(kind='command', text='! ' + body.strip()))
        elif tag in ('local-command-stdout', 'bash-stdout', 'bash-stderr'):
            body = ANSI.sub('', body).strip()
            if body:
                out.append(entry(kind='output', text=body[:OUTPUT_LIMIT]))
        elif tag == 'task-notification':
            summary = re.search(r'<summary>(.*?)</summary>', body, re.S)
            if summary:
                out.append(entry(kind='notice', text=' '.join(summary.group(1).split())[:300]))
    return out


def entries(item, provider: str, offset: int):
    """What one transcript record shows: messages, the agent's notes between
    tool runs, tool runs and how they ended, commands, notices and
    compactions. Reasoning is never shown."""
    if not isinstance(item, dict):
        return []
    timestamp = str(item.get('timestamp', ''))[:40]
    parts = []

    def entry(**fields):
        parts.append(None)
        return {'id': f'{offset}:{len(parts) - 1}', 'timestamp': timestamp, **fields}

    if provider == 'antigravity':
        kind = item.get('kind')
        if kind == antigravity.USER and item.get('text', '').strip():
            return [entry(kind='message', role='user', text=item['text'])]
        if kind == antigravity.RESPONSE:
            out = [entry(kind='message', role='assistant', text=item['text'])] if item.get('text', '').strip() else []
            return out + [entry(kind='tool', tool=call['id'], **_run(call['name'], call['args']))
                          for call in item.get('calls', [])]
        # A tool still running has no result yet; its step is read again.
        if kind == antigravity.TOOL and item.get('final') and item['call']['id']:
            return [entry(kind='result', tool=item['call']['id'], error=item['error'])]
        return [entry(kind='compact')] if kind == antigravity.COMPACT else []

    if provider == 'codex':
        body = item.get('payload')
        if item.get('type') == 'compacted':
            return [entry(kind='compact')]
        if item.get('type') != 'response_item' or not isinstance(body, dict):
            return []
        kind = body.get('type')
        if kind == 'message':
            role = body.get('role')
            if role not in ('user', 'assistant') or body.get('channel') in ('analysis', 'summary'):
                return []
            content = body.get('content')
            text = '\n'.join(p['text'] for p in (content if isinstance(content, list) else []) if isinstance(p, dict)
                             and p.get('type') in ('input_text', 'output_text', 'text') and isinstance(p.get('text'), str))
            if not text.strip() or role == 'user' and text.lstrip().startswith(CODEX_CONTEXT):
                return []
            return [entry(kind='message', role=role, text=text)]
        if kind in ('function_call', 'custom_tool_call', 'local_shell_call'):
            call = str(body.get('call_id') or body.get('id') or '')
            return [entry(kind='tool', tool=call, **_run(str(body.get('name') or 'shell'),
                                                         body.get('arguments', body.get('input', body.get('action', '')))))]
        if kind in ('function_call_output', 'custom_tool_call_output', 'local_shell_call_output'):
            return [entry(kind='result', tool=str(body.get('call_id') or ''), error=False)]
        return []

    # What the reader typed while the agent worked reaches it as an attachment, in the middle of its turn.
    queued = item.get('attachment') if item.get('type') == 'attachment' else None
    if isinstance(queued, dict) and queued.get('type') == 'queued_command':
        item = {**item, 'type': 'user', 'message': {'role': 'user', 'content': queued.get('prompt')}}
    if item.get('type') not in ('user', 'assistant') or item.get('isSidechain') or item.get('isMeta'):
        return []
    if item.get('isCompactSummary'):
        return [entry(kind='compact')]
    body = item.get('message')
    if not isinstance(body, dict) or body.get('role') not in ('user', 'assistant'):
        return []
    role, content = body['role'], body.get('content')
    if isinstance(content, str):
        content = [{'type': 'text', 'text': content}]
    out = []
    for part in content if isinstance(content, list) else []:
        if not isinstance(part, dict):
            continue
        kind = part.get('type')
        if kind == 'text' and isinstance(part.get('text'), str):
            if role == 'user':
                out += _user_text(part['text'], entry)
            elif part['text'].strip():
                out.append(entry(kind='message', role=role, text=part['text']))
        elif kind == 'thinking' and isinstance(part.get('thinking'), str) and part['thinking'].strip():
            # A progress update: words for the reader between tool runs. Reasoning comes as a blank one.
            out.append(entry(kind='note', text=part['thinking'].strip()))
        elif kind == 'image':
            out.append(entry(kind='message', role=role, text='*(이미지)*'))
        elif kind == 'tool_use':
            out.append(entry(kind='tool', tool=str(part.get('id', '')), **_run(str(part.get('name', '')), part.get('input'))))
        elif kind == 'tool_result':
            out.append(entry(kind='result', tool=str(part.get('tool_use_id', '')), error=bool(part.get('is_error'))))
    return out


def _boundary(stream, offset: int):
    """Whether `offset` starts a record (follows a newline) in this file."""
    if offset == 0:
        return True
    stream.seek(offset - 1)
    return stream.read(1) == b'\n'


def _records(stream, end: int):
    """Complete records up to `end`; an unfinished append is read next time."""
    while stream.tell() < end:
        offset = stream.tell()
        line = stream.readline(min(CHUNK + 1, end - offset))
        if not line.endswith(b'\n') or len(line) > CHUNK:
            return offset
        try:
            yield offset, json.loads(line)
        except (ValueError, UnicodeDecodeError):
            continue
    return stream.tell()


def _page_start(found, limit: int):
    """A page holds `limit` messages and the tool runs between them."""
    messages = [i for i, e in enumerate(found) if e['kind'] == 'message']
    first = messages[-limit] if len(messages) > limit else 0
    return max(first, len(found) - 10 * limit)


def _resume(steps, start: int):
    """Where the next read starts: the first step still being written, else after the last."""
    return next((s['idx'] for s in steps if not s['final']), steps[-1]['idx'] + 1 if steps else start)


def _steps_transcript(path: Path, before: int | None, limit: int, after: int | None):
    """Antigravity's steps are numbered, and a running step is written again, so
    `end` is the first step that may still change."""
    size, latest = antigravity.version(path)
    version = f'{size}:{latest}'
    if after is not None:
        found, last = antigravity.steps(path, start=after, count=STEPS)
        if after > (last if last is not None else -1) + 1:
            return {'reset': True, 'entries': [], 'end': 0, 'version': version, 'sourceBytes': size}
        return {'entries': [e for s in found for e in entries(s, 'antigravity', s['idx'])],
                'end': _resume(found, after), 'version': version, 'sourceBytes': size}
    read, found, end, below = [], [], None, before
    while True:
        batch, _ = antigravity.steps(path, below=below, count=STEPS)
        if end is None and before is None:
            end = _resume(batch, 0)
        read = batch + read
        found = [e for s in batch for e in entries(s, 'antigravity', s['idx'])] + found
        messages = sum(e['kind'] == 'message' for e in found)
        if len(batch) < STEPS or messages > limit or len(found) > 10 * limit:
            break
        below = batch[0]['idx']
    first = _page_start(found, limit)
    previous = int(found[first]['id'].split(':')[0]) if first > 0 else read[0]['idx'] if read else 0
    return {'entries': found[first:], 'before': previous if previous > 0 else None, 'end': end,
            'version': version, 'sourceBytes': size, 'limited': False}


def transcript(path: Path, provider: str, before: int | None = None, limit: int = 40, after: int | None = None):
    """Byte cursors keep pages stable as a transcript grows. `after` reads only
    what was appended since a page's `end`."""
    if provider == 'antigravity':
        return _steps_transcript(path, before, limit, after)
    found = []
    with path.open('rb') as stream:
        size = os.fstat(stream.fileno()).st_size
        version = f'{size}:{os.fstat(stream.fileno()).st_mtime_ns}'
        if after is not None:
            # An offset that isn't a record boundary of this file, or more new
            # text than one read, starts the page again.
            if after > size or size - after > CHUNK or not _boundary(stream, after):
                return {'reset': True, 'entries': [], 'end': size, 'version': version, 'sourceBytes': size}
            stream.seek(after)
            reader = _records(stream, size)
            while True:
                try:
                    offset, item = next(reader)
                except StopIteration as done:
                    stop = done.value
                    break
                found += entries(item, provider, offset)
            return {'entries': found, 'end': stop, 'version': version, 'sourceBytes': size}
        end = min(size, before) if before is not None else size
        start = max(0, end - CHUNK)
        stream.seek(start)
        if start:
            stream.readline(min(CHUNK, end - start))  # bounded partial first record
        scan_start = stream.tell()
        reader = _records(stream, end)
        while True:
            try:
                offset, item = next(reader)
            except StopIteration as done:
                stop = done.value if done.value is not None else end
                break
            found += entries(item, provider, offset)
    first = _page_start(found, limit)
    page = found[first:]
    previous = int(page[0]['id'].split(':')[0]) if first > 0 else scan_start if scan_start < end else start
    return {'entries': page, 'before': previous if previous > 0 else None, 'end': stop if before is None else None,
            'version': version, 'sourceBytes': size, 'limited': scan_start >= end and start > 0}


SPANS = (256 * 1024, 1024 * 1024, CHUNK)   # how far back a request is looked for


def asked(entry):
    """Whether this is the reader's request."""
    return entry['kind'] == 'command' or entry['kind'] == 'message' and entry.get('role') == 'user'


def last_turn(path: Path, provider: str):
    """The last request and what followed it (without a request, all that was
    read), and where the next read starts."""
    if provider == 'antigravity':
        page = transcript(path, provider)
        found, end = page['entries'], page['end']
    else:
        for span in SPANS:
            found = []
            with path.open('rb') as stream:
                size = os.fstat(stream.fileno()).st_size
                start = max(0, size - span)
                stream.seek(start)
                if start:
                    stream.readline(span)   # the rest of the record `start` fell into
                end = stream.tell()
                for offset, item in _records(stream, size):
                    found += entries(item, provider, offset)
                    end = stream.tell()
            if start == 0 or any(map(asked, found)):
                break
    at = next((i for i in range(len(found) - 1, -1, -1) if asked(found[i])), 0)
    return found[at:], end


def tool_detail(path: Path, provider: str, offset: int, tool: str, size_limit: int = 40000):
    """A tool run's input and output, read when someone opens it."""
    found = {'input': '', 'output': '', 'error': False, 'done': False}
    if provider == 'antigravity':
        steps, _ = antigravity.steps(path, start=offset, count=STEPS)
        if not steps or steps[0]['idx'] != offset:
            return None
        for step in steps:
            call = next((c for c in step.get('calls', []) if c['id'] == tool), None)
            if call:
                found['input'] = _readable(call['args'])
            if step['kind'] == antigravity.TOOL and step['call']['id'] == tool:
                found.update(output=ANSI.sub('', step['output']), error=step['error'], done=step['final'])
                break
        return _limited(found, size_limit)
    with path.open('rb') as stream:
        size = os.fstat(stream.fileno()).st_size
        if offset >= size or not _boundary(stream, offset):
            return None
        stream.seek(offset)
        reader = _records(stream, min(size, offset + 4 * CHUNK))
        for _, item in reader:
            body = item.get('payload') if provider == 'codex' else (item.get('message') or {})
            if not isinstance(body, dict):
                continue
            parts = [body] if provider == 'codex' else body.get('content') if isinstance(body.get('content'), list) else []
            for part in parts:
                if not isinstance(part, dict):
                    continue
                call = part.get('call_id') or part.get('id') if provider == 'codex' else part.get('id')
                result = part.get('call_id') if provider == 'codex' else part.get('tool_use_id')
                if part.get('type') in ('tool_use', 'function_call', 'custom_tool_call', 'local_shell_call') and call == tool:
                    found['input'] = _readable(part.get('input', part.get('arguments', part.get('action', ''))))
                elif part.get('type') in ('tool_result', 'function_call_output', 'custom_tool_call_output', 'local_shell_call_output') and result == tool:
                    value = part.get('content', part.get('output', ''))
                    if isinstance(value, list):
                        value = '\n'.join(p.get('text', '') if isinstance(p, dict) else str(p) for p in value
                                          if not isinstance(p, dict) or p.get('type') in (None, 'text', 'input_text', 'output_text'))
                    found['output'] = ANSI.sub('', str(value))
                    found['error'] = bool(part.get('is_error'))
                    found['done'] = True
            if found['done']:
                break
    return _limited(found, size_limit)


def _readable(value):
    """A tool's arguments, JSON laid out over lines."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            pass
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2)


def _limited(found, size_limit: int):
    for key in ('input', 'output'):
        if len(found[key]) > size_limit:
            found[key] = found[key][:size_limit] + f'\n… ({len(found[key]) - size_limit:,}자 생략)'
    return found


class Bindings:
    def __init__(self):
        self.path = config.STATE_DIR / '.conversation-bindings.json'
        self.values = {}
        self.lock = threading.Lock()
        try:
            self.values = json.loads(self.path.read_text())
            if not isinstance(self.values, dict):
                self.values = {}
        except (OSError, ValueError):
            pass

    @staticmethod
    def owner(session_name: str, process: str, cwd: str):
        return hashlib.sha256(json.dumps([session_name, process, cwd]).encode()).hexdigest()

    def put(self, owner: str, key: str | None):
        with self.lock:
            updated = dict(self.values)
            if key:
                updated[owner] = key
            else:
                updated.pop(owner, None)
            # Restrict state and replace atomically; no transcript contents are stored.
            fd, name = tempfile.mkstemp(prefix='.conversation-bindings.', dir=self.path.parent)
            temp = Path(name)
            try:
                with os.fdopen(fd, 'w') as stream:
                    json.dump(updated, stream)
                temp.replace(self.path)
                self.values = updated
            finally:
                temp.unlink(missing_ok=True)


bindings = Bindings()
