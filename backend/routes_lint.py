"""Lint for Python being edited: what ruff finds in the source as the tab holds
it (saved or not). A project's own ruff settings apply; without them only the
checks for real mistakes run (undefined names, unused imports, syntax errors,
E4/E7/E9/F), since ruff's own defaults would also flag style across research
code. A finding ruff can fix safely carries its edits. `/format` lays the
source out as ruff format does (정렬), only when asked."""
import asyncio
import json
import re
import shutil
import sys
from pathlib import Path

from fastapi import APIRouter, Depends

from .auth import verify
from .logger import log
from .models import LintRequest
from .routes_file import _forbidden, _safe_path

router = APIRouter(prefix="/api")

_TIMEOUT = 10
_FINDINGS = 500
_MISTAKES = 'E4,E7,E9,F'
# What stops the code from running, or names nothing: an error; the rest are warnings.
_ERRORS = {'invalid-syntax', 'E902', 'E999', 'F821', 'F822', 'F823', 'F701', 'F702', 'F704', 'F706', 'F707'}
_CONFIGS = ('ruff.toml', '.ruff.toml')


def _ruff() -> str | None:
    beside = Path(sys.executable).with_name('ruff')   # the server's venv; supervisord's PATH may not have it
    return str(beside) if beside.is_file() else shutil.which('ruff')


def _has_settings(p: Path) -> bool:
    """A ruff.toml, or a pyproject.toml with a [tool.ruff] table, in the file's folder or above."""
    for folder in p.parents:
        if any((folder / name).is_file() for name in _CONFIGS):
            return True
        project = folder / 'pyproject.toml'
        try:
            if project.is_file() and '[tool.ruff' in project.read_text(errors='replace')[:200_000]:
                return True
        except OSError:
            pass
    return False


def _place(loc: dict | None) -> tuple[int, int] | None:
    if not isinstance(loc, dict) or not isinstance(loc.get('row'), int) or not isinstance(loc.get('column'), int):
        return None
    return loc['row'], loc['column']


def _finding(d: dict) -> dict | None:
    start, end = _place(d.get('location')), _place(d.get('end_location'))
    if not start or not end:
        return None
    code = d.get('code') or 'invalid-syntax'
    out = {"row": start[0], "col": start[1], "endRow": end[0], "endCol": end[1], "code": code,
           "message": str(d.get('message') or '')[:500], "severity": 'error' if code in _ERRORS else 'warning'}
    fix = d.get('fix')
    if isinstance(fix, dict) and fix.get('applicability') == 'safe' and isinstance(fix.get('edits'), list):
        edits = []
        for e in fix['edits']:
            a, b = _place(e.get('location')), _place(e.get('end_location'))
            if not a or not b or not isinstance(e.get('content'), str):
                edits = []
                break
            edits.append({"row": a[0], "col": a[1], "endRow": b[0], "endCol": b[1], "content": e['content']})
        if edits:
            out["fix"] = {"message": str(fix.get('message') or ''), "edits": edits}
    return out


@router.post("/lint")
async def lint(req: LintRequest, _=Depends(verify)):
    """Ruff's findings for `content`, read as the file at `path` (whose folder
    decides the settings). Rows and columns count from 1, columns in characters."""
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    if p.suffix.lower() not in ('.py', '.pyi'):
        return {"available": True, "findings": []}
    exe = _ruff()
    if not exe:
        return {"available": False, "findings": []}
    args = [exe, 'check', '--output-format=json', '--no-cache', '--exit-zero']
    if not await asyncio.to_thread(_has_settings, p):
        args += ['--isolated', '--select', _MISTAKES]
    folder = p.parent if p.parent.is_dir() else None
    proc = await asyncio.create_subprocess_exec(*args, '--stdin-filename', str(p), '-', cwd=folder,
                                                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(req.content.encode()), _TIMEOUT)
    except asyncio.TimeoutError:
        proc.kill()
        return {"available": True, "findings": []}
    try:
        found = json.loads(out or b'[]')
    except ValueError:
        log.warning("ruff gave no JSON for %s: %s", p, err.decode(errors='replace')[:300])
        return {"available": True, "findings": []}
    findings = [f for f in map(_finding, found if isinstance(found, list) else []) if f]
    return {"available": True, "findings": findings[:_FINDINGS]}


@router.post("/format")
async def format_source(req: LintRequest, _=Depends(verify)):
    """`content` laid out by `ruff format`, read as the file at `path` (its
    project's settings apply); `error` when it can't be parsed."""
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    exe = _ruff()
    if not exe or p.suffix.lower() not in ('.py', '.pyi'):
        return {"error": "이 서버에서는 이 파일을 정렬할 수 없습니다."}
    folder = p.parent if p.parent.is_dir() else None
    proc = await asyncio.create_subprocess_exec(exe, 'format', '--no-cache', '--stdin-filename', str(p), '-', cwd=folder,
                                                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(req.content.encode()), _TIMEOUT)
    except asyncio.TimeoutError:
        proc.kill()
        return {"error": "정렬이 너무 오래 걸려 멈췄습니다."}
    if proc.returncode != 0:
        reason = err.decode(errors='replace').strip().splitlines()
        where = re.search(r':(\d+):(\d+): (.*)$', reason[0]) if reason else None
        return {"error": f"{where[1]}행의 문법 오류 때문에 정렬하지 못했습니다: {where[3]}" if where else "문법 오류 때문에 정렬하지 못했습니다."}
    return {"content": out.decode()}
