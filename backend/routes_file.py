import asyncio
import hashlib
import json
import mimetypes
import os
import re
import shutil
import time
import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, Request, Query
from fastapi.responses import FileResponse, StreamingResponse, JSONResponse
from starlette.requests import ClientDisconnect

from . import config
from .auth import verify
from .logger import log
from .models import (
    FileWriteRequest, RenameRequest, DeleteRequest, MkdirRequest,
    NotesSaveRequest, NoteDeleteRequest,
)

router = APIRouter(prefix="/api")


def _safe_path(path: str) -> Path | None:
    """Resolve path and verify it lies inside an ALLOWED_ROOTS entry. Returns None on violation."""
    if not path:
        return None
    try:
        p = Path(os.path.expanduser(path)).resolve()
    except (OSError, ValueError):
        return None
    for root in config.ALLOWED_ROOTS:
        if p == root or p.is_relative_to(root):
            return p
    log.warning("path traversal blocked: %r → %s", path, p)
    return None


def _forbidden():
    return JSONResponse({"error": "Forbidden path"}, 403)


@router.get("/browse")
async def browse(path: str = Query("~"), _=Depends(verify)):
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_dir():
        return JSONResponse({"ok": False, "error": "폴더가 존재하지 않습니다."}, 404)
    dirs = sorted([d.name for d in p.iterdir() if d.is_dir() and not d.name.startswith(".")])
    return {"path": str(p), "dirs": dirs, "isDir": True}


@router.get("/files")
async def files(path: str = Query("~"), _=Depends(verify)):
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_dir():
        return {"path": str(p), "entries": []}
    entries = []
    try:
        for item in sorted(p.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
            if item.name.startswith("."):
                continue
            stat = item.stat()
            entries.append({
                "name": item.name,
                "type": "dir" if item.is_dir() else "file",
                "size": stat.st_size if item.is_file() else 0,
                "mtime": int(stat.st_mtime * 1000),
            })
    except PermissionError:
        pass
    return {"path": str(p), "entries": entries}


@router.get("/file")
async def read_file(path: str = Query(...), _=Depends(verify)):
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    if p.stat().st_size > 10 * 1024 * 1024:
        return JSONResponse({"error": "File too large"}, 413)
    try:
        raw = p.read_bytes()
        content = raw.decode("utf-8", errors="replace")
    except Exception as e:
        return JSONResponse({"error": str(e)}, 500)
    return {"path": str(p), "content": content, "size": len(raw), "version": hashlib.sha256(raw).hexdigest()}


def _signature(st):
    return f"{st.st_mtime_ns}:{st.st_size}:{st.st_ino}"


@router.get("/file-stat")
async def file_stat(path: str = Query(...), _=Depends(verify)):
    """Cheap change signal for open previews: they poll this every second and
    read the file only when it changes (atomic writers swap the inode)."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    try:
        st = p.stat()
    except OSError:
        return JSONResponse({"error": "Not a file"}, 404)
    if not p.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    return {"signature": _signature(st)}


@router.get("/file-raw")
async def read_file_raw(path: str = Query(...), download: bool = False, _=Depends(verify)):
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    mime = mimetypes.guess_type(str(p))[0] or "application/octet-stream"
    if download:
        # Saved under its own name (phones ignore the link's `download`), with
        # its size known and Range answered, so a dropped download can resume.
        return FileResponse(p, media_type=mime, filename=p.name, content_disposition_type="attachment")

    try:
        f = open(p, "rb")
    except OSError:
        return JSONResponse({"error": "Not a file"}, 404)

    def iterfile():
        with f:
            while chunk := f.read(65536):
                yield chunk

    # The version these bytes are, for a view that keeps its copy (a PDF):
    # `/api/file-stat` then tells it whether the file changed since.
    return StreamingResponse(iterfile(), media_type=mime, headers={"X-File-Signature": _signature(os.fstat(f.fileno()))})


_TEX_ROOT = re.compile(r'^\s*%\s*!\s*TEX\s+root\s*=\s*(.+?)\s*$', re.I | re.M)
_TEX_CLASS = re.compile(r'^[^%\n]*\\documentclass', re.M)
_TEX_INPUT = re.compile(r'\\(?:input|include|subfile)\s*\{([^{}\n]+)\}')
_TEX_FILES = 40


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


@router.get("/tex-project")
async def tex_project(path: str = Query(...), _=Depends(verify)):
    """A LaTeX source's document: its main file and the PDF made from it
    (beside the main file, named after it)."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if p.suffix.lower() != '.tex' or not p.is_file():
        return JSONResponse({"error": "Not a LaTeX file"}, 404)
    root = await asyncio.to_thread(_tex_root, p)
    pdf = root.with_suffix('.pdf')
    return {"root": str(root), "pdf": str(pdf), "exists": pdf.is_file()}


_DIFF_MAX = 800_000  # cap diff payload so a huge change set doesn't flood the client


async def _git(args: list[str], cwd: str) -> tuple[int, str]:
    try:
        proc = await asyncio.create_subprocess_exec(
            "git", "-C", cwd, *args,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(proc.communicate(), timeout=10)
        return proc.returncode, out.decode("utf-8", errors="replace")
    except Exception as e:
        log.debug("git %s failed: %s", args, e)
        return 1, ""


@router.get("/git/diff")
async def git_diff(path: str = Query(...), _=Depends(verify)):
    """Uncommitted changes (working tree vs HEAD) for a folder or a single file
    — shows what an agent has changed. Returns empty if the path isn't in a repo."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    d = str(p if p.is_dir() else p.parent)
    rc, top = await _git(["rev-parse", "--show-toplevel"], d)
    if rc != 0:
        return {"ok": True, "isRepo": False, "diff": "", "files": []}
    if p.is_dir():
        _, diff = await _git(["diff", "HEAD"], d)
        _, status = await _git(["status", "--porcelain"], d)
        files = [ln[3:] for ln in status.splitlines() if ln.strip()]
    else:
        _, diff = await _git(["diff", "HEAD", "--", str(p)], d)
        files = []
    truncated = len(diff) > _DIFF_MAX
    return {"ok": True, "isRepo": True, "diff": diff[:_DIFF_MAX], "truncated": truncated,
            "files": files, "root": top.strip()}


@router.post("/file")
async def write_file(req: FileWriteRequest, _=Depends(verify)):
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    tmp = None
    try:
        if req.expectedVersion is not None:
            current = hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else ''
            if current != req.expectedVersion:
                return JSONResponse({"ok": False, "error": "파일이 외부에서 변경되었습니다. 변경 내용을 보관한 뒤 새로고침하여 비교해 주세요."}, 409)
        p.parent.mkdir(parents=True, exist_ok=True)
        # Atomic write: a crash/concurrent write mid-way would otherwise leave a
        # truncated/corrupt file. Write to a sibling temp, then os.replace().
        with tempfile.NamedTemporaryFile(dir=p.parent, prefix=f".{p.name}.tmp-", delete=False) as f:
            tmp = Path(f.name)
            f.write(req.content.encode('utf-8'))
        if p.exists():
            tmp.chmod(p.stat().st_mode & 0o777)
        os.replace(tmp, p)
    except Exception as e:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        return {"ok": False, "error": str(e)}
    return {"ok": True, "path": str(p), "version": hashlib.sha256(req.content.encode("utf-8")).hexdigest()}


@router.post("/rename")
async def rename(req: RenameRequest, _=Depends(verify)):
    src = _safe_path(req.from_path)
    dst = _safe_path(req.to_path)
    if src is None or dst is None:
        return _forbidden()
    try:
        src.rename(dst)
    except Exception as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True}


@router.post("/delete")
async def delete(req: DeleteRequest, _=Depends(verify)):
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    try:
        if p.is_dir():
            shutil.rmtree(p)
        else:
            p.unlink()
    except Exception as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True}


@router.post("/mkdir")
async def mkdir(req: MkdirRequest, _=Depends(verify)):
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    try:
        p.mkdir(parents=True, exist_ok=True)
    except Exception as e:
        return {"ok": False, "error": str(e)}
    return {"ok": True, "path": str(p)}


# ── Uploads ──
# A file goes up in pieces: each request carries `offset` into a file of
# `size` bytes and is appended to a hidden part file beside the target. A
# dropped connection or a server restart (a deploy) costs one piece: the next
# request learns where the part ends and continues there. No size limit
# applies but the disk's, and no request is larger than a piece, so the
# gateway's body limit never comes into it. A request without `upload` is the
# whole file at once (notebook copies).
_UPLOAD_ID = re.compile(r"[0-9a-f]{32}")
UPLOAD_PART_AGE = 24 * 3600          # a part nobody continued for a day was abandoned
UPLOAD_RESERVE = 512 * 1024 ** 2     # what an upload leaves free on the disk


def _upload_part(directory: Path, upload: str) -> Path:
    return directory / f".upload-{upload}.part"


def _sweep_parts(directory: Path) -> None:
    now = time.time()
    for part in directory.glob(".upload-*.part"):
        try:
            if now - part.stat().st_mtime > UPLOAD_PART_AGE:
                part.unlink()
        except OSError:
            pass


def _land(part: Path, target: Path, exists: str) -> Path:
    """Move a finished part to its name; never over a file unless asked to replace it."""
    if exists == "replace" and target.is_file():
        os.replace(part, target)
        return target
    candidate, n = target, 1
    while True:
        try:
            os.link(part, candidate)   # fails rather than replace a file that appeared meanwhile
            part.unlink()
            return candidate
        except FileExistsError:
            n += 1
            candidate = target.with_name(f"{target.stem} ({n}){target.suffix}")


@router.post("/upload")
async def upload(
    request: Request,
    name: str = Query("", max_length=255),
    dir: str = Query("", max_length=4096),
    upload: str = Query("", max_length=32),
    offset: int = Query(0, ge=0),
    size: int = Query(-1, ge=-1),
    exists: str = Query("ask", pattern="^(ask|replace|keep)$"),
    _=Depends(verify),
):
    target_dir = _safe_path(dir) if dir else Path.home()
    if target_dir is None:
        return _forbidden()
    target = _safe_path(str(target_dir / name))
    if target is None:
        return _forbidden()
    if not name or Path(name).name != name or name in ('.', '..'):
        return JSONResponse({"ok": False, "error": "Invalid filename"}, 400)
    whole = not upload
    if whole:
        upload, offset, size = uuid.uuid4().hex, 0, -1
    elif not _UPLOAD_ID.fullmatch(upload):
        return JSONResponse({"ok": False, "error": "Invalid upload id"}, 400)
    part = _upload_part(target.parent, upload)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        if offset == 0:
            _sweep_parts(target.parent)
            if exists == "ask" and target.exists():
                return JSONResponse({"ok": False, "exists": True, "error": "같은 이름의 파일이 있습니다."}, 409)
            if size > 0 and shutil.disk_usage(target.parent).free < size + UPLOAD_RESERVE:
                return JSONResponse({"ok": False, "error": "디스크 공간이 부족합니다."}, 507)
        else:
            have = part.stat().st_size if part.exists() else 0
            if have != offset:
                return JSONResponse({"ok": False, "offset": have}, 409)
        written = 0
        with open(part, "wb" if offset == 0 else "ab") as f:
            async for chunk in request.stream():
                written += len(chunk)
                if size >= 0 and offset + written > size:
                    part.unlink(missing_ok=True)
                    return JSONResponse({"ok": False, "error": "파일 크기가 맞지 않습니다."}, 400)
                f.write(chunk)
        if size >= 0 and offset + written < size:
            return {"ok": True, "offset": offset + written}
        landed = _land(part, target, exists)
    except ClientDisconnect:
        # What arrived stays for the next request, which continues from its end.
        if whole:
            part.unlink(missing_ok=True)
        return JSONResponse({"ok": False, "error": "연결이 끊겼습니다."}, 499)
    except Exception as e:
        part.unlink(missing_ok=True)
        log.warning("upload to %s failed: %s", target, e)
        return JSONResponse({"ok": False, "error": str(e)}, 500)
    return {"ok": True, "path": str(landed), "name": landed.name}


@router.delete("/upload")
async def cancel_upload(
    dir: str = Query("", max_length=4096),
    upload: str = Query(..., max_length=32),
    _=Depends(verify),
):
    directory = _safe_path(dir) if dir else Path.home()
    if directory is None:
        return _forbidden()
    if not _UPLOAD_ID.fullmatch(upload):
        return JSONResponse({"ok": False, "error": "Invalid upload id"}, 400)
    _upload_part(directory, upload).unlink(missing_ok=True)
    return {"ok": True}



# ── Notes / Annotations ──

NOTES_DIR = Path.home() / ".agentboard" / "notes"


def _notes_file(filepath: str) -> Path:
    h = hashlib.sha256(filepath.encode()).hexdigest()[:16]
    return NOTES_DIR / f"{h}.json"


@router.get("/notes")
async def get_notes(path: str = Query(...), _=Depends(verify)):
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    nf = _notes_file(str(p))
    if not nf.exists():
        return {"path": str(p), "notes": []}
    try:
        data = json.loads(nf.read_text())
        return {"path": str(p), "notes": data.get("notes", [])}
    except Exception as e:
        log.warning("notes file unreadable for %s: %s", p, e)
        return {"path": str(p), "notes": []}


@router.post("/notes")
async def save_notes(req: NotesSaveRequest, _=Depends(verify)):
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    NOTES_DIR.mkdir(parents=True, exist_ok=True)
    nf = _notes_file(str(p))
    # PDF memos save on every pause in typing: a write cut off halfway would
    # leave a file that loads as no memos at all, so swap a finished one in.
    with tempfile.NamedTemporaryFile('w', dir=NOTES_DIR, prefix=nf.stem, suffix='.tmp', delete=False, encoding='utf-8') as f:
        json.dump({"filePath": str(p), "notes": req.notes, "updatedAt": int(time.time())}, f, ensure_ascii=False)
    os.replace(f.name, nf)
    return {"ok": True}


@router.post("/notes/delete")
async def delete_note(req: NoteDeleteRequest, _=Depends(verify)):
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    start = req.startLine
    end = req.endLine
    nf = _notes_file(str(p))
    if not nf.exists():
        return {"ok": True}
    try:
        data = json.loads(nf.read_text())
        data["notes"] = [n for n in data.get("notes", []) if not (n.get("startLine") == start and n.get("endLine") == end)]
        nf.write_text(json.dumps(data, ensure_ascii=False))
    except Exception as e:
        log.warning("note delete failed for %s: %s", p, e)
    return {"ok": True}
