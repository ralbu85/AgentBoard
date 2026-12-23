import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .auth import verify
from . import conversations, mentions, task_titles, tmux
from .sessions import store

router = APIRouter(prefix='/api/conversations', dependencies=[Depends(verify)])


async def context(id):
    session = store.get(id)
    if not session:
        raise HTTPException(404, '로컬 터미널 세션을 찾을 수 없습니다.')
    # The streamer keeps the pane's process current; ask tmux only before it has.
    pid = int(getattr(session, 'pane_pid', 0) or (await tmux.display_info(session.session_name)).get('pid') or 0)
    if not conversations.process_identity(pid):
        raise HTTPException(409, '실행 중인 터미널을 확인할 수 없습니다.')
    return session, pid


async def manual(session, pid):
    """Transcripts in the workspace and the one chosen for this agent by hand.
    Scanning every transcript is slow, so this runs only when no exact owner is known."""
    candidates = await asyncio.to_thread(conversations.inventory, session.cwd)
    generation = await asyncio.to_thread(conversations.agent_generation, pid)
    owner = conversations.bindings.owner(session.session_name, conversations.process_identity(pid) + ':' + generation, session.cwd)
    return candidates, owner


async def source(session, pid):
    """The transcript this pane's agent writes: its own process registry or open
    log first (exact, a few ms), else the one chosen by hand. Never the newest file."""
    exact = await asyncio.to_thread(task_titles.exact_source, pid, session.cwd)
    if exact:
        path, provider, _ = exact
        key = await asyncio.to_thread(conversations.source_key, path, provider)
        if key:
            return key, path, provider, 'automatic', []
    candidates, owner = await manual(session, pid)
    choices = sorted([{'key': k, 'provider': m['provider'], 'id': m['id'], 'timestamp': m['timestamp']}
                      for k, (_, m) in candidates.items()], key=lambda x: x['timestamp'], reverse=True)
    key = conversations.bindings.values.get(owner)
    if key not in candidates:
        return None, None, None, 'automatic', choices
    path, meta = candidates[key]
    return key, path, meta['provider'], 'manual', choices


@router.get('/{id}')
async def read(id: str, before: int | None = Query(None, ge=0), after: int | None = Query(None, ge=0),
               source_id: str | None = Query(None, alias='source', max_length=80), limit: int = Query(40, ge=1, le=200)):
    session, pid = await context(id)
    key, path, provider, mode, choices = await source(session, pid)
    if source_id is not None and source_id != key:
        raise HTTPException(409, '대화 연결이 변경되었습니다. 다시 불러와 주세요.')
    if not key:
        return {'available': False, 'choices': choices, 'entries': [], 'before': None,
                'reason': '자동으로 확인된 대화가 없습니다. 이 터미널의 대화를 직접 선택해 주세요.'}
    data = await asyncio.to_thread(conversations.transcript, path, provider, before, limit, after)
    return {'available': True, 'source': key, 'binding': mode, 'provider': provider, 'choices': choices, **data}


@router.get('/{id}/tool')
async def tool(id: str, at: int = Query(ge=0), tool_id: str = Query(alias='tool', min_length=1, max_length=200),
               source_id: str = Query(alias='source', max_length=80)):
    session, pid = await context(id)
    key, path, provider, _, _ = await source(session, pid)
    if not key or source_id != key:
        raise HTTPException(409, '대화 연결이 변경되었습니다. 다시 불러와 주세요.')
    detail = await asyncio.to_thread(conversations.tool_detail, path, provider, at, tool_id)
    if detail is None:
        raise HTTPException(404, '도구 실행 기록을 찾을 수 없습니다.')
    return detail


class Names(BaseModel):
    names: list[Annotated[str, Field(min_length=1, max_length=1000)]] = Field(max_length=400)
    near: list[Annotated[str, Field(min_length=1, max_length=4096)]] = Field(default=[], max_length=400)


@router.post('/{id}/files')
async def files(id: str, body: Names):
    """Which of the names an agent wrote are files or folders here."""
    session = store.get(id)
    if not session:
        raise HTTPException(404, '로컬 터미널 세션을 찾을 수 없습니다.')
    return {'files': await mentions.find(session.cwd, body.names, body.near)}


class Bind(BaseModel):
    source: str | None = Field(default=None, max_length=80)


@router.put('/{id}')
async def bind(id: str, body: Bind):
    session, pid = await context(id)
    candidates, owner = await manual(session, pid)
    if body.source is not None and body.source not in candidates:
        raise HTTPException(400, '이 워크스페이스에서 확인된 대화만 연결할 수 있습니다.')
    await asyncio.to_thread(conversations.bindings.put, owner, body.source)
    return {'ok': True}
