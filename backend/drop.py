"""Files an assistant outside the app hands over: into `_muse/` of a folder the
briefing shows, as new files only. A key of its own; nothing is replaced,
removed or read back, and no agent is told to read what arrived."""
from __future__ import annotations

import os
import shutil
import unicodedata
import uuid
from pathlib import Path

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect

from . import briefing, config, session_state
from .logger import log
from .routes_file import UPLOAD_RESERVE, _land

KEY_FILE = config.STATE_DIR / '.drop.key'
FOLDER = '_muse'
LIMIT = 100 * 1024 ** 2    # one file
HOLDS = 500                # files the folder takes before its owner clears it


def authorize(request: Request):
    briefing.admit(request, KEY_FILE, 'x-drop-key')


def folder(workspace: str):
    """The workspace named, by its path or its folder's name: one the app shows, on this machine."""
    paths = sorted({s['cwd'].rstrip('/') for s in briefing.shown(session_state.sessions())
                    if not s.get('host') and os.path.isabs(s.get('cwd') or '')})
    hits = [p for p in paths if p == workspace.rstrip('/')] or [p for p in paths if os.path.basename(p) == workspace]
    if not hits:
        raise HTTPException(404, '브리핑에 나오는 워크스페이스가 아닙니다.')
    if len(hits) > 1:
        raise HTTPException(409, '같은 이름의 워크스페이스가 여럿입니다. 브리핑의 path로 지정하세요.')
    return Path(hits[0])


def file_name(name: str):
    name = unicodedata.normalize('NFC', name).strip()
    if (not name or Path(name).name != name or name.startswith('.') or '\\' in name
            or any(ord(c) < 32 or ord(c) == 127 for c in name) or len(name.encode()) > 200):
        raise HTTPException(400, '파일 이름만 받습니다 (경로, 점으로 시작하는 이름, 200바이트를 넘는 이름은 안 됩니다).')
    return name


async def receive(request: Request, workspace: str, name: str):
    name = file_name(name)
    into = folder(workspace) / FOLDER
    declared = request.headers.get('content-length', '')
    if declared.isdigit() and int(declared) > LIMIT:
        raise HTTPException(413, '파일이 너무 큽니다 (100 MB까지).')
    part = None
    try:
        # The folder itself, never a link someone left under its name.
        if into.is_symlink() or into.exists() and not into.is_dir():
            raise HTTPException(409, f'{FOLDER}가 폴더가 아닙니다.')
        into.mkdir(exist_ok=True)
        if len(os.listdir(into)) >= HOLDS:
            raise HTTPException(507, f'{FOLDER}가 가득 찼습니다. 주인이 비워야 합니다.')
        if shutil.disk_usage(into).free < LIMIT + UPLOAD_RESERVE:
            raise HTTPException(507, '디스크 공간이 부족합니다.')
        part = into / f'.drop-{uuid.uuid4().hex}.part'
        size = 0
        with open(part, 'xb') as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > LIMIT:
                    raise HTTPException(413, '파일이 너무 큽니다 (100 MB까지).')
                f.write(chunk)
        if not size:
            raise HTTPException(400, '빈 파일입니다.')
        landed = _land(part, into / name, 'keep')   # beside a file of that name, never over it
    except ClientDisconnect:
        raise HTTPException(400, '연결이 끊겼습니다.')
    except OSError as exc:
        log.warning('drop into %s failed: %s', into, exc)
        raise HTTPException(500, '파일을 쓰지 못했습니다.')
    finally:
        if part:
            part.unlink(missing_ok=True)
    log.info('drop: %d bytes into %s', size, into)
    return {'ok': True, 'name': landed.name, 'path': str(landed), 'size': size}
