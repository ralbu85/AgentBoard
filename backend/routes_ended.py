"""Sessions that were ended, opening one's conversation again, and which could be ended."""
import asyncio

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import briefing, commands, ended, streamer, tmux
from .auth import verify
from .sessions import store

router = APIRouter(prefix='/api', dependencies=[Depends(verify)])


class Reopen(BaseModel):
    id: str = Field(pattern=r'^[0-9a-f]{32}$')


@router.get('/ended')
async def sessions():
    return {'sessions': ended.listing(store)}


@router.post('/ended/open')
async def reopen(body: Reopen):
    try:
        return {'ok': True, 'id': await ended.reopen(store, lambda msg: commands.apply_command(store, streamer, tmux, msg), body.id)}
    except ended.Gone as why:
        raise HTTPException(409, str(why)) from why


@router.get('/session-use')
async def session_use():
    """When each session here was last used and what ending it would cost. Used is a
    request or an answer, as its transcript has them (output moves by itself, and the
    app counts that from its own start); without one, when its window last changed."""
    moved = await tmux.last_output()

    async def one(session):
        turn, _ = await asyncio.to_thread(briefing.turn_of, session.pane_pid, session.cwd) if session.pane_pid else ({}, '')
        talked = max(turn.get('request_at', 0), turn.get('reply_at', 0)) or moved.get(session.session_name, 0)
        # A conversation opened again lately is in use, however old it is.
        return session.id, {'usedAt': int(max(talked, session.created_at)), **await ended.asks(session)}
    return {'sessions': dict(await asyncio.gather(*(one(s) for s in store.all() if s.status == 'running')))}
