"""A LaTeX file's document: its main file, the PDF made from it, and where a
spot of that PDF is in the source (and back), read from the SyncTeX map TeX
writes beside the PDF. Every compile on this machine writes one
(tools/synctex/install.sh), and keeps a copy of the .tex files it read. A map
is used only when it comes from the compile that wrote the PDF. Its lines are
those of that copy: they are followed into the source as it is now by a line
diff, and a line written since (not in the PDF) gets no answer, never a guess.
The compile's .log is read the same way: what it reported about a file is put
on that file's lines as they are now (`/tex-log`)."""
import asyncio
import difflib
import hashlib
import re
import shutil
import time
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from . import texlog
from .auth import verify
from .models import LintRequest
from .routes_file import _forbidden, _safe_path

router = APIRouter(prefix="/api")

_TEX_ROOT = re.compile(r'^\s*%\s*!\s*TEX\s+root\s*=\s*(.+?)\s*$', re.I | re.M)
_TEX_CLASS = re.compile(r'^[^%\n]*\\documentclass', re.M)
_TEX_INPUT = re.compile(r'\\(?:input|include|subfile)\s*\{([^{}\n]+)\}')
_TEX_FILES = 40
_SAME_COMPILE = 10   # seconds between the PDF and its map: TeX writes both as it ends
_SYNCTEX_TIMEOUT = 10
_COPIES = Path.home() / '.cache' / 'agentboard' / 'synctex'   # where the wrapper copies the sources
_CHECK = Path(__file__).resolve().parents[1] / 'tools' / 'synctex' / 'install.sh'
_wrapper_seen: tuple[float, bool] | None = None
_LOG_BYTES = 8_000_000
_ISSUES = 200
_logs: dict[str, tuple[tuple[float, int], list[texlog.Issue]]] = {}   # a log's issues, while it is unchanged
_roots: dict[str, tuple[float, Path]] = {}   # a file's main file, known for a minute


def _tex_text(p: Path) -> str:
    try:
        with open(p, encoding='utf-8', errors='replace') as f:
            return f.read(2_000_000)
    except OSError:
        return ''


def _tex_files(root: Path) -> list[Path]:
    """The main file and every file it pulls in (\\input, \\include), in reading
    order. Their paths are relative to the main file's folder, as TeX reads them."""
    files, queue = [], [root]
    while queue and len(files) < _TEX_FILES:
        f = queue.pop(0)
        if f in files:
            continue
        files.append(f)
        found = []
        for m in _TEX_INPUT.finditer(re.sub(r'(?<!\\)%.*', '', _tex_text(f))):
            name = m[1].strip()
            p = _safe_path(str(root.parent / (name if name.endswith('.tex') else name + '.tex')))
            if p and p.is_file():
                found.append(p)
        queue[:0] = found   # depth first: an included file's own inputs come before the next one
    return files


def _tex_root(p: Path) -> Path:
    """The file a LaTeX source is compiled from: named by `% !TEX root =`, the file
    itself when it has \\documentclass, or a main file beside it or one folder up
    that pulls it in."""
    text = _tex_text(p)
    m = _TEX_ROOT.search(text[:4000])
    if m:
        named = _safe_path(str(p.parent / m[1]))
        if named and named.is_file():
            return named
    if _TEX_CLASS.search(text):
        return p
    for folder in (p.parent, p.parent.parent):
        for main in sorted(folder.glob('*.tex'))[:30]:
            if main != p and _safe_path(str(main)) and _TEX_CLASS.search(_tex_text(main)) and p in _tex_files(main):
                return main
    return p


def _root_of(p: Path) -> Path:
    """`_tex_root`, remembered for a minute: lint asks after every pause in typing."""
    hit = _roots.get(str(p))
    if hit and time.monotonic() - hit[0] < 60:
        return hit[1]
    root = _tex_root(p)
    _roots[str(p)] = (time.monotonic(), root)
    while len(_roots) > 200:
        _roots.pop(next(iter(_roots)))
    return root


def _synctex_map(pdf: Path) -> Path | None:
    for name in (pdf.with_suffix('.synctex.gz'), pdf.with_suffix('.synctex')):
        if name.is_file():
            return name
    return None


def _map_state(pdf: Path) -> str:
    """'ok' when the map beside the PDF comes from the compile that wrote it."""
    sync = _synctex_map(pdf)
    if not sync or not pdf.is_file():
        return 'missing'
    return 'ok' if abs(sync.stat().st_mtime - pdf.stat().st_mtime) <= _SAME_COMPILE else 'stale'


def _edited(source: Path, pdf: Path) -> bool:
    """The source changed after the map was written: its lines may have moved."""
    sync = _synctex_map(pdf)
    return not sync or source.stat().st_mtime > sync.stat().st_mtime + 2


def _compiled_copy(source: Path, pdf: Path) -> list[str] | None:
    """`source` as the compile that wrote the PDF's map read it (the wrapper's
    copy, made as that compile ended), by lines."""
    sync = _synctex_map(pdf)
    if not sync:
        return None
    folder = _COPIES / hashlib.sha1(str(sync).encode()).hexdigest()[:20]
    try:
        if (folder / '.map').read_text().strip() != str(sync):
            return None
        # Made right after this map: a later compile without the wrapper leaves an older copy.
        if not 0 <= folder.stat().st_mtime - sync.stat().st_mtime < 120:
            return None
        cwd = Path((folder / '.cwd').read_text().strip())
        return (folder / source.relative_to(cwd)).read_text(errors='replace').split('\n')
    except (OSError, ValueError):
        return None


def _lines(path: Path) -> list[str]:
    return path.read_text(errors='replace').split('\n')


def _blocks(old: list[str], new: list[str]):
    return difflib.SequenceMatcher(None, old, new, autojunk=False).get_opcodes()


def _now_line(old: list[str], new: list[str], line: int) -> tuple[int | None, bool]:
    """A line of the compiled copy → that line in the source now, and whether it
    was rewritten since (then: where its rewrite is). None when it was deleted."""
    for tag, i1, i2, j1, j2 in _blocks(old, new):
        if i1 <= line - 1 < i2:
            if tag == 'equal':
                return j1 + line - i1, False
            if tag == 'replace':
                return (j1 + line - i1 if i2 - i1 == j2 - j1 else j1 + 1), True
            return None, True
    return None, True


def _compiled_line(old: list[str], new: list[str], line: int) -> tuple[int | None, bool]:
    """A line of the source now → that line in the compiled copy. None when it
    was written since and so isn't in the PDF."""
    for tag, i1, i2, j1, j2 in _blocks(old, new):
        if j1 <= line - 1 < j2:
            if tag == 'equal':
                return i1 + line - j1, False
            if tag == 'replace' and i2 - i1 == j2 - j1:
                return i1 + line - j1, True
            return None, True
    return None, True


def _log_issues(log: Path) -> list[texlog.Issue]:
    st = log.stat()
    stamp = (st.st_mtime, st.st_size)
    hit = _logs.get(str(log))
    if hit and hit[0] == stamp:
        return hit[1]
    with open(log, 'rb') as f:
        issues = texlog.parse(f.read(_LOG_BYTES))
    _logs[str(log)] = (stamp, issues)
    while len(_logs) > 20:
        _logs.pop(next(iter(_logs)))
    return issues


def _as_compiled(source: Path, root: Path, log: Path) -> list[str] | None:
    """`source` as the compile that wrote `log` read it: the wrapper's copy from
    that compile, or the file itself when it wasn't saved since."""
    pdf = root.with_suffix('.pdf')
    sync = _synctex_map(pdf)
    if sync and abs(sync.stat().st_mtime - log.stat().st_mtime) <= _SAME_COMPILE:
        copy = _compiled_copy(source, pdf)
        if copy is not None:
            return copy
    return _lines(source) if source.stat().st_mtime <= log.stat().st_mtime else None


def _names(name: str, source: Path, root: Path) -> bool:
    """Whether a file the log names (from where TeX ran: the main file's folder, or one above) is `source`."""
    for base in ([Path('/')] if name.startswith('/') else [root.parent, root.parent.parent]):
        try:
            if (base / name).resolve() == source:
                return True
        except (OSError, ValueError):
            pass
    return False


def _report(source: Path, content: str) -> dict:
    root = _root_of(source)
    log = root.with_suffix('.log')
    if not log.is_file():
        return {"state": "missing", "issues": []}
    found = [i for i in _log_issues(log) if _names(i.file, source, root)]
    if not found:
        return {"state": "ok", "issues": []}
    compiled = _as_compiled(source, root, log)
    if compiled is None:
        return {"state": "edited", "issues": []}
    now = content.split('\n')
    issues = []
    for issue in found:
        line, changed = (issue.line, False) if compiled == now else _now_line(compiled, now, issue.line)
        if line is None or changed:   # rewritten since: it may be what was fixed
            continue
        issues.append({"line": line, "severity": issue.severity, "message": issue.message, "token": issue.token})
    return {"state": "ok", "issues": issues[:_ISSUES]}


async def _synctex(*args: str) -> str:
    exe = shutil.which('synctex')
    if not exe:
        return ''
    proc = await asyncio.create_subprocess_exec(exe, *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), _SYNCTEX_TIMEOUT)
    except asyncio.TimeoutError:
        proc.kill()
        return ''
    return out.decode(errors='replace')


async def _wrapped() -> bool:
    """Whether a compile in a new session goes through the wrapper, and so writes
    a map: without it, compiling again links nothing. Known for a minute."""
    global _wrapper_seen
    if _wrapper_seen and time.monotonic() - _wrapper_seen[0] < 60:
        return _wrapper_seen[1]
    try:
        proc = await asyncio.create_subprocess_exec('sh', str(_CHECK), '--check', stdout=asyncio.subprocess.DEVNULL,
                                                    stderr=asyncio.subprocess.DEVNULL)
    except OSError:
        return True   # unknown: don't claim it is missing
    try:
        wrapped = await asyncio.wait_for(proc.wait(), _SYNCTEX_TIMEOUT) != 1   # 2: an older copy, still writes maps
    except asyncio.TimeoutError:
        proc.kill()
        return True
    _wrapper_seen = (time.monotonic(), wrapped)
    return wrapped


def _refused(reason: str):
    return JSONResponse({"error": reason}, 409)


def _pdf_arg(pdf: str):
    p = _safe_path(pdf)
    if p is None:
        return None, _forbidden()
    if p.suffix.lower() != '.pdf' or not p.is_file():
        return None, JSONResponse({"error": "Not a PDF"}, 404)
    return p, None


@router.get("/tex-project")
async def tex_project(path: str = Query(...), _=Depends(verify)):
    """A LaTeX source's document: its main file, the PDF made from it (beside
    the main file, named after it), whether that PDF has a current map, and
    without one, whether compiling again would write one (`wrapped`)."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if p.suffix.lower() != '.tex' or not p.is_file():
        return JSONResponse({"error": "Not a LaTeX file"}, 404)
    root = await asyncio.to_thread(_tex_root, p)
    pdf = root.with_suffix('.pdf')
    state = _map_state(pdf) if pdf.is_file() else 'missing'
    if state == 'ok' and _edited(p, pdf) and await asyncio.to_thread(_compiled_copy, p, pdf) is None:
        state = 'edited'
    wrapped = state == 'ok' or await _wrapped()
    return {"root": str(root), "pdf": str(pdf), "exists": pdf.is_file(), "synctex": state, "wrapped": wrapped}


@router.get("/synctex/edit")
async def synctex_edit(pdf: str = Query(..., max_length=4096), page: int = Query(..., ge=1, le=100_000),
                       x: float = Query(..., ge=0, le=100_000), y: float = Query(..., ge=0, le=100_000), _=Depends(verify)):
    """A point of a PDF page (in points from its top left) → the source file and line."""
    p, error = _pdf_arg(pdf)
    if error:
        return error
    state = _map_state(p)
    if state != 'ok':
        return _refused(state)
    out = await _synctex('edit', '-o', f'{page}:{x:.2f}:{y:.2f}:{p}')
    found = re.search(r'^Input:(.+)$', out, re.M), re.search(r'^Line:(\d+)$', out, re.M)
    if not found[0] or not found[1]:
        return _refused('none')
    name = found[0][1].strip()
    # A relative name is relative to where TeX ran: the PDF's folder, or one above it (an output folder).
    source = None
    for base in ([Path('/')] if name.startswith('/') else [p.parent, p.parent.parent, p.parent.parent.parent]):
        candidate = _safe_path(str(base / name))
        if candidate and candidate.is_file():
            source = candidate
            break
    if source is None or source.suffix.lower() != '.tex':
        return _refused('outside')   # a reference list (.bbl), a class's running head …
    line = int(found[1][1])
    old = await asyncio.to_thread(_compiled_copy, source, p)
    if old is None:
        return _refused('edited') if _edited(source, p) else {"file": str(source), "line": line, "changed": False}
    new = await asyncio.to_thread(_lines, source)
    now, changed = (line, False) if old == new else _now_line(old, new, line)
    if now is None:
        return _refused('removed')
    return {"file": str(source), "line": now, "changed": changed}


@router.get("/synctex/view")
async def synctex_view(pdf: str = Query(..., max_length=4096), file: str = Query(..., max_length=4096),
                       line: int = Query(..., ge=1, le=10_000_000), _=Depends(verify)):
    """A source line → the boxes it set in the PDF (page, and points from the page's top left)."""
    p, error = _pdf_arg(pdf)
    if error:
        return error
    source = _safe_path(file)
    if source is None:
        return _forbidden()
    if not source.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    state = _map_state(p)
    if state != 'ok':
        return _refused(state)
    old, changed = await asyncio.to_thread(_compiled_copy, source, p), False
    if old is None:
        if _edited(source, p):
            return _refused('edited')
    else:
        new = await asyncio.to_thread(_lines, source)
        if old != new:
            line, changed = _compiled_line(old, new, line)
            if line is None:
                return _refused('new')
    out = await _synctex('view', '-i', f'{line}:0:{source}', '-o', str(p))
    boxes = []
    for record in out.split('Output:')[1:]:
        fields = dict(re.findall(r'^(Page|h|v|W|H):(-?[\d.]+)$', record, re.M))
        if {'Page', 'h', 'v', 'W', 'H'} <= fields.keys():
            boxes.append({"page": int(float(fields['Page'])), "h": float(fields['h']), "v": float(fields['v']), "W": float(fields['W']), "H": float(fields['H'])})
    if not boxes:
        return _refused('none')
    return {"boxes": boxes[:20], "changed": changed}


@router.post("/tex-log")
async def tex_log(req: LintRequest, _=Depends(verify)):
    """What the last compile of a LaTeX file's document reported about this file
    (the .log beside its main file), on the lines of `content`, the source as the
    tab holds it. `edited` when the file was saved since and that compile's copy
    is gone: its lines can't be placed."""
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    if p.suffix.lower() != '.tex' or not p.is_file():
        return {"state": "missing", "issues": []}
    return await asyncio.to_thread(_report, p, req.content)
