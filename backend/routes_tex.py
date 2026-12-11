"""A LaTeX file's document: its main file, the PDF made from it, and where a
spot of that PDF is in the source (and back), read from the SyncTeX map TeX
writes beside the PDF. Every compile on this machine writes one
(tools/synctex/install.sh). A map is used only when it comes from the compile
that wrote the PDF and the source hasn't changed since: otherwise nothing is
answered, never a guess."""
import asyncio
import re
import shutil
from pathlib import Path

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from .auth import verify
from .routes_file import _forbidden, _safe_path

router = APIRouter(prefix="/api")

_TEX_ROOT = re.compile(r'^\s*%\s*!\s*TEX\s+root\s*=\s*(.+?)\s*$', re.I | re.M)
_TEX_CLASS = re.compile(r'^[^%\n]*\\documentclass', re.M)
_TEX_INPUT = re.compile(r'\\(?:input|include|subfile)\s*\{([^{}\n]+)\}')
_TEX_FILES = 40
_SAME_COMPILE = 10   # seconds between the PDF and its map: TeX writes both as it ends
_SYNCTEX_TIMEOUT = 10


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
    the main file, named after it) and whether that PDF has a current map."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if p.suffix.lower() != '.tex' or not p.is_file():
        return JSONResponse({"error": "Not a LaTeX file"}, 404)
    root = await asyncio.to_thread(_tex_root, p)
    pdf = root.with_suffix('.pdf')
    return {"root": str(root), "pdf": str(pdf), "exists": pdf.is_file(), "synctex": _map_state(pdf) if pdf.is_file() else 'missing'}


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
    if _edited(source, p):
        return _refused('edited')
    return {"file": str(source), "line": int(found[1][1])}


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
    if _edited(source, p):
        return _refused('edited')
    out = await _synctex('view', '-i', f'{line}:0:{source}', '-o', str(p))
    boxes = []
    for record in out.split('Output:')[1:]:
        fields = dict(re.findall(r'^(Page|h|v|W|H):(-?[\d.]+)$', record, re.M))
        if {'Page', 'h', 'v', 'W', 'H'} <= fields.keys():
            boxes.append({"page": int(float(fields['Page'])), "h": float(fields['h']), "v": float(fields['v']), "W": float(fields['W']), "H": float(fields['H'])})
    if not boxes:
        return _refused('none')
    return {"boxes": boxes[:20]}
