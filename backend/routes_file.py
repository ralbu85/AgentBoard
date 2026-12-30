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
import zipfile
from xml.etree import ElementTree
from pathlib import Path

from fastapi import APIRouter, Depends, Request, Query
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.requests import ClientDisconnect

from . import config, convert, office, textfile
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
    st = p.stat()   # before the bytes: a write in between then shows as a change
    if st.st_size > 10 * 1024 * 1024:
        return JSONResponse({"error": "File too large"}, 413)
    try:
        raw = p.read_bytes()
    except Exception as e:
        return JSONResponse({"error": str(e)}, 500)
    version = hashlib.sha256(raw).hexdigest()
    text = textfile.decode(raw)
    if text is None:   # no text: a tab must not edit it (textfile)
        return {"path": str(p), "content": "", "binary": True, "size": len(raw), "version": version}
    return {"path": str(p), "content": text[0], "encoding": text[1], "size": len(raw), "version": version, "signature": _signature(st)}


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
    return {"signature": _signature(st), "size": st.st_size, "modified": st.st_mtime}


@router.get("/office-preview")
async def office_preview(path: str = Query(...), _=Depends(verify)):
    """An Office file's contents to read in a tab (office.py): an Excel book's
    sheets (an .xls or .ods one converted by LibreOffice first), a Word or
    Hangul document's blocks, a deck's slides."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    source = p
    if p.suffix.lower() in convert.TO_XLSX:   # an old Excel or OpenDocument sheet: through LibreOffice
        made = await convert.converted(p, _signature(p.stat()), 'xlsx')
        if isinstance(made, str):
            return JSONResponse({"error": made}, 422)
        source = made
    try:
        found = await asyncio.to_thread(office.preview, source)
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, ElementTree.ParseError) as e:
        log.warning("office preview failed for %s: %s", p, e)
        return JSONResponse({"error": "읽을 수 없는 파일입니다."}, 422)
    if found is None:
        return JSONResponse({"error": "이 형식은 미리 볼 수 없습니다."}, 415)
    return found


@router.get("/office-pdf")
async def office_pdf(path: str = Query(...), check: bool = False, _=Depends(verify)):
    """A Word, PowerPoint or OpenDocument file as LibreOffice prints it (a PDF,
    made once per version of the file). `check=1` converts and answers whether
    it worked, so the page can say why before the PDF viewer asks for it.
    X-File-Signature names the source's version, which the viewer follows."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    if p.suffix.lower() not in convert.TO_PDF:
        return JSONResponse({"error": "이 형식은 PDF로 바꾸지 않습니다."}, 415)
    signature = _signature(p.stat())
    made = await convert.converted(p, signature, 'pdf')
    if isinstance(made, str):
        return JSONResponse({"error": made}, 422)
    if check:
        return {"ok": True}
    return FileResponse(made, media_type="application/pdf", headers={"X-File-Signature": signature})


@router.get("/office-convert")
async def office_convert(path: str = Query(...), _=Depends(verify)):
    """An old Office file (.doc, .ppt, .xls and their OpenDocument and RTF kin)
    as the OOXML file LibreOffice makes of it, for the browser's editors to show
    read-only. X-File-Signature names the source's version."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    if not p.is_file():
        return JSONResponse({"error": "Not a file"}, 404)
    to = convert.TO_OOXML.get(p.suffix.lower())
    if to is None:
        return JSONResponse({"error": "이 형식은 바꾸지 않습니다."}, 415)
    signature = _signature(p.stat())
    made = await convert.converted(p, signature, to)
    if isinstance(made, str):
        return JSONResponse({"error": made}, 422)
    return FileResponse(made, media_type="application/octet-stream", headers={"X-File-Signature": signature})


@router.get("/file-raw")
async def read_file_raw(request: Request, path: str = Query(...), download: bool = False, _=Depends(verify)):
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
        st = p.stat()
    except OSError:
        return JSONResponse({"error": "Not a file"}, 404)
    # Ranges answered, so a video seeks and Safari plays it. The version these
    # bytes are, for a view that keeps its copy (a PDF): `/api/file-stat` then
    # tells it whether the file changed since.
    # A browser may keep them, asking each time whether they are still the
    # file's: a picture shown again costs one short answer, not its bytes.
    headers = {"X-File-Signature": _signature(st), "ETag": f'"{_signature(st)}"', "Cache-Control": "private, no-cache"}
    if request.headers.get("if-none-match", "").removeprefix("W/") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    return FileResponse(p, media_type=mime, stat_result=st, headers=headers)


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


_NEW_FILES_MAX = 50          # new (untracked) files a diff shows
_NEW_FILE_BYTES = 200_000    # past this a new file is named, its lines left out


def _new_file_diff(rel: str, p: Path) -> str:
    """A new (untracked) file as `git diff` shows one added: every line `+`.
    A link shows where it points, as git records it; it is never followed."""
    head = f"diff --git a/{rel} b/{rel}\n"
    try:
        if p.is_symlink():
            target = os.readlink(p)
            return (head + f"new file mode 120000\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1 @@\n+{target}\n"
                    "\\ No newline at end of file\n")
        if not p.is_file():
            return ""
        st = p.stat()
        head += f"new file mode {'100755' if st.st_mode & 0o111 else '100644'}\n"
        if st.st_size > _NEW_FILE_BYTES:
            return head + f"(새 파일 {st.st_size // 1024} KB: {_NEW_FILE_BYTES // 1000} KB가 넘어 내용은 싣지 않았습니다)\n"
        data = p.read_bytes()
    except OSError:
        return ""
    if not data:
        return head
    if b"\0" in data[:8000]:
        return head + f"Binary files /dev/null and b/{rel} differ\n"
    text = data.decode("utf-8", errors="replace")
    lines = text.split("\n")
    ends = text.endswith("\n")
    if ends:
        lines.pop()
    count = "" if len(lines) == 1 else f",{len(lines)}"
    out = head + f"--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1{count} @@\n" + "".join(f"+{line}\n" for line in lines)
    return out if ends else out + "\\ No newline at end of file\n"


def _new_files_diff(folder: str, rels: list[str]) -> str:
    out = ""
    for rel in rels:
        out += _new_file_diff(rel, Path(folder) / rel)
        if len(out) > _DIFF_MAX:
            break
    return out


@router.get("/git/diff")
async def git_diff(path: str = Query(...), _=Depends(verify)):
    """Uncommitted changes (working tree vs HEAD) for a folder or a single file
    — shows what an agent has changed, new files included (up to
    _NEW_FILES_MAX). Paths are the folder's own (`--relative`): a subfolder shows
    its changes only. Returns empty if the path isn't in a repo."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    d = str(p if p.is_dir() else p.parent)
    rc, top = await _git(["rev-parse", "--show-toplevel"], d)
    if rc != 0:
        return {"ok": True, "isRepo": False, "diff": "", "files": []}
    # A repository without a commit yet: compare with the empty tree.
    rc, _ = await _git(["rev-parse", "--verify", "-q", "HEAD"], d)
    base = "HEAD" if rc == 0 else (await _git(["hash-object", "-t", "tree", "/dev/null"], d))[1].strip()
    only = [] if p.is_dir() else ["--", p.name]
    # quotePath off: a Korean file name stays readable, not octal escapes.
    _, diff = await _git(["-c", "core.quotePath=false", "diff", base, "--relative", *only], d)
    _, untracked = await _git(["ls-files", "--others", "--exclude-standard", "-z", *only], d)
    new = [rel for rel in untracked.split("\0") if rel]
    if p.is_dir():
        _, status = await _git(["status", "--porcelain"], d)
        files = [ln[3:] for ln in status.splitlines() if ln.strip()]
    else:
        files = []
    diff += await asyncio.to_thread(_new_files_diff, d, new[:_NEW_FILES_MAX])
    truncated = len(diff) > _DIFF_MAX or len(new) > _NEW_FILES_MAX
    return {"ok": True, "isRepo": True, "diff": diff[:_DIFF_MAX], "truncated": truncated,
            "files": files, "root": top.strip()}


@router.post("/file")
async def write_file(req: FileWriteRequest, _=Depends(verify)):
    p = _safe_path(req.path)
    if p is None:
        return _forbidden()
    tmp = None
    try:
        data = textfile.encode(req.content, req.encoding)
    except UnicodeEncodeError as e:
        bad = req.content[e.start:e.end]
        return {"ok": False, "error": f"이 파일은 {req.encoding.upper()}로 저장되어 있어 「{bad}」 글자를 담을 수 없습니다. 그 글자를 빼고 저장해 주세요."}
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
            f.write(data)
        if p.exists():
            tmp.chmod(p.stat().st_mode & 0o777)
        # Taken before the rename, which keeps all three: a write right after ours isn't named as ours.
        signature = _signature(tmp.stat())
        os.replace(tmp, p)
    except Exception as e:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        return {"ok": False, "error": str(e)}
    return {"ok": True, "path": str(p), "version": hashlib.sha256(data).hexdigest(), "signature": signature}


_DOC_MAX = 256 * 1024 * 1024
# Where a document is kept as it was before an editor first wrote over it: out of
# the user's folders (a `.bak` beside it would show in git and to agents).
BACKUPS = Path.home() / '.cache' / 'agentboard' / 'office' / 'backup'
_BACKUPS_KEPT = 200
# An edited document goes back in its own container: an OLE compound file or a zip.
_OLE = b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'
_DOC_MAGIC = {'.hwp': _OLE, '.hwpx': b'PK\x03\x04', '.xlsx': b'PK\x03\x04', '.xlsm': b'PK\x03\x04',
              '.docx': b'PK\x03\x04', '.pptx': b'PK\x03\x04'}


def _keep_backup(p: Path) -> Path:
    BACKUPS.mkdir(parents=True, exist_ok=True)
    tag = hashlib.sha1(str(p).encode()).hexdigest()[:8]
    kept = BACKUPS / f"{time.strftime('%Y%m%d-%H%M%S')}-{tag}-{p.name}"
    shutil.copy2(p, kept)
    for old in sorted(BACKUPS.iterdir(), key=lambda f: f.name)[:-_BACKUPS_KEPT]:   # named by when kept
        old.unlink(missing_ok=True)
    return kept


@router.post("/file-bytes")
async def write_file_bytes(request: Request, path: str = Query(...), expected: str = Query(..., max_length=128),
                           backup: bool = False, _=Depends(verify)):
    """An edited document (Hangul, Excel, Word, PowerPoint) written over its file
    from the bytes its editor exported. Only over the version the editor opened
    (`expected`, the signature `/api/file-raw` sent), only bytes in the format the
    name says, and with `backup` (an editor's first write) the file as it was is
    copied to BACKUPS first."""
    p = _safe_path(path)
    if p is None:
        return _forbidden()
    magic = _DOC_MAGIC.get(p.suffix.lower())
    if magic is None:
        return JSONResponse({"ok": False, "error": "이 형식은 여기서 저장하지 않습니다."}, 415)
    if not p.is_file():
        return JSONResponse({"ok": False, "error": "파일이 없습니다."}, 404)
    if int(request.headers.get('content-length') or 0) > _DOC_MAX:
        return JSONResponse({"ok": False, "error": "256MB가 넘는 문서는 저장하지 않습니다."}, 413)
    try:
        data = await request.body()
    except ClientDisconnect:
        return JSONResponse({"ok": False, "error": "연결이 끊겨 저장하지 못했습니다."}, 400)
    if len(data) > _DOC_MAX:
        return JSONResponse({"ok": False, "error": "256MB가 넘는 문서는 저장하지 않습니다."}, 413)
    if not data.startswith(magic):
        log.warning("refused a %s save of %s: not that format", p.suffix, p)
        return JSONResponse({"ok": False, "error": "편집기가 만든 내용이 이 형식의 파일이 아니라 저장하지 않았습니다."}, 422)
    current = _signature(p.stat())
    if current != expected:
        return JSONResponse({"ok": False, "error": "파일이 바깥에서 바뀌었습니다.", "signature": current}, 409)
    tmp = None
    kept = None
    try:
        if backup:
            kept = await asyncio.to_thread(_keep_backup, p)
        with tempfile.NamedTemporaryFile(dir=p.parent, prefix=f".{p.name}.tmp-", delete=False) as f:
            tmp = Path(f.name)
            f.write(data)
        tmp.chmod(p.stat().st_mode & 0o777)
        if _signature(p.stat()) != expected:   # written meanwhile: leave theirs
            tmp.unlink(missing_ok=True)
            return JSONResponse({"ok": False, "error": "파일이 바깥에서 바뀌었습니다.", "signature": _signature(p.stat())}, 409)
        os.replace(tmp, p)
    except OSError as e:
        if tmp:
            tmp.unlink(missing_ok=True)
        log.warning("document save of %s failed: %s", p, e)
        return JSONResponse({"ok": False, "error": str(e)}, 500)
    return {"ok": True, "signature": _signature(p.stat()), "backup": str(kept) if kept else None}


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
