from fastapi import APIRouter, Depends, Query

from . import briefing

# Its own key, not the cookie: the assistant that reads this can do nothing else here.
router = APIRouter(prefix='/api/briefing', dependencies=[Depends(briefing.authorize)])


@router.get('')
async def read(workspace: str | None = Query(None, max_length=200), hours: int | None = Query(None, ge=1, le=720)):
    return await briefing.collect(workspace, hours)
