"""Sessions that were ended, and opening one's conversation again."""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from . import commands, ended, streamer, tmux
from .auth import verify
from .sessions import store

router = APIRouter(prefix='/api/ended', dependencies=[Depends(verify)])


class Reopen(BaseModel):
    id: str = Field(pattern=r'^[0-9a-f]{32}$')


@router.get('')
async def sessions():
    return {'sessions': ended.listing(store)}


@router.post('/open')
async def reopen(body: Reopen):
    try:
        return {'ok': True, 'id': await ended.reopen(store, lambda msg: commands.apply_command(store, streamer, tmux, msg), body.id)}
    except ended.Gone as why:
        raise HTTPException(409, str(why)) from why
