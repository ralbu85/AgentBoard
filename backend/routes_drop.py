from fastapi import APIRouter, Depends, Query, Request

from . import drop

# A second key, apart from the briefing's: reading what goes on doesn't grant putting a file here.
router = APIRouter(prefix='/api/drop', dependencies=[Depends(drop.authorize)])


@router.post('')
async def put(request: Request, workspace: str = Query(..., min_length=1, max_length=4096),
              name: str = Query(..., min_length=1, max_length=255)):
    return await drop.receive(request, workspace, name)
