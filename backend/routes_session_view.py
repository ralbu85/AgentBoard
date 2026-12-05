"""What every device shows the same: session-tab visibility and order, the
other open tabs of each workspace, and the workspace list. The tab a device is
looking at stays its own; the last one picked anywhere is kept so a device
coming back can continue there."""
import json
import os
from typing import Annotated, Literal
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from . import config
from .routes_notebook import authorize

router = APIRouter(prefix='/api/session-view', dependencies=[Depends(authorize)])
STATE_FILE = config.STATE_DIR / '.session-view.json'
MAX_TABS = 200
MAX_WORKSPACES = 500

Text = Annotated[str, Field(max_length=8192)]


def read_state():
    if not STATE_FILE.exists():
        return {'revision': 0, 'visibility': {}, 'orders': {}}
    try:
        return json.loads(STATE_FILE.read_text())
    except (ValueError, OSError) as exc:
        raise HTTPException(503, '세션 탭 설정을 읽을 수 없습니다.') from exc


class BrowserHistory(BaseModel):
    history: list[Text] = Field(default_factory=list, max_length=50)
    index: int = Field(default=-1, ge=-1, le=49)


class SharedTab(BaseModel):
    """A tab as every device opens it: where it points, never what it holds."""
    id: str = Field(min_length=1, max_length=4096)
    type: Literal['code', 'markdown', 'latex', 'pdf', 'image', 'notebook', 'browser']
    path: str = Field(default='', max_length=4096)
    name: str = Field(default='', max_length=512)
    lang: str = Field(default='', max_length=64)
    content: str = Field(default='', max_length=8192)  # a PDF's or image's address
    browser: BrowserHistory | None = None


class Change(BaseModel):
    action: Literal['visibility', 'order', 'seed',
                    'tab-open', 'tab-close', 'tab-order', 'tab-select', 'tab-seed',
                    'workspace-add', 'workspace-hide', 'workspace-restore', 'workspace-order', 'workspace-seed']
    key: str = Field(default='', max_length=8192)
    hidden: bool = False
    items: list[str] = Field(default_factory=list, max_length=2000)
    id: str = Field(default='', max_length=4096)
    cwd: str = Field(default='', max_length=4096)
    device: str = Field(default='', max_length=64)
    tab: SharedTab | None = None
    tabs: list[SharedTab] = Field(default_factory=list, max_length=MAX_TABS)
    folders: list[Text] = Field(default_factory=list, max_length=MAX_WORKSPACES)
    hiddenKeys: list[Text] = Field(default_factory=list, max_length=MAX_WORKSPACES)
    baseline: dict[str, float] = Field(default_factory=dict)


@router.get('')
async def get_state():
    from .sessions import store
    from .agents import registry
    retire_ended([s.to_dict() for s in store.all()] + registry.mirror())
    return read_state()


@router.post('')
async def change(body: Change):
    if any(len(item) > 8192 for item in body.items) or len(body.baseline) > MAX_WORKSPACES:
        raise HTTPException(400, '세션 설정이 너무 큽니다.')
    # No await between read and atomic replace: operations from two browsers
    # merge into the latest state instead of overwriting unrelated sessions.
    state = read_state()
    if body.action == 'visibility':
        state['visibility'][body.key] = body.hidden
    elif body.action == 'order':
        state['orders'][body.key] = list(dict.fromkeys(body.items))
    elif body.action == 'seed':
        for key in body.items:
            state['visibility'].setdefault(key, True)
    elif body.action.startswith('tab-'):
        return change_tabs(state, body)
    else:
        change_workspaces(state, body)
    return commit(state)


def change_tabs(state, body: Change):
    tabs = state.setdefault('tabs', {})
    if body.key not in tabs and len(tabs) >= MAX_WORKSPACES:
        raise HTTPException(400, '워크스페이스가 너무 많습니다.')
    if body.action == 'tab-seed':
        # Tabs a device kept before they were shared all join the list (each
        # device sends them once), after the ones already there.
        current = tabs.setdefault(body.key, [])
        for tab in body.tabs:
            entry = tab.model_dump(exclude_none=True)
            if same_tab(current, entry) < 0 and len(current) < MAX_TABS:
                current.append(entry)
        return commit(state)
    if body.action == 'tab-select':
        state.setdefault('selected', {})[body.key] = body.id
        state['last'] = {'key': body.key, 'id': body.id, 'revision': state['revision'] + 1, 'device': body.device}
        # Nobody follows a selection live; devices read it when they come back.
        return commit(state, announce=False)
    current = tabs.setdefault(body.key, [])
    if body.action == 'tab-open' and body.tab:
        tab = body.tab.model_dump(exclude_none=True)
        index = same_tab(current, tab)
        if index >= 0:
            current[index] = tab
        elif len(current) >= MAX_TABS:
            raise HTTPException(400, '탭이 너무 많습니다.')
        else:
            current.append(tab)
    elif body.action == 'tab-close':
        tabs[body.key] = [t for t in current if t['id'] != body.id]
    elif body.action == 'tab-order':
        # Terminal tabs are placed by id; they open and close with their session.
        by_id = {t['id']: t for t in current}
        ordered = [by_id.get(item) or {'id': item, 'type': 'terminal'} for item in dict.fromkeys(body.items)
                   if item in by_id or item.startswith('terminal:')]
        listed = set(body.items)
        tabs[body.key] = ordered + [t for t in current if t['id'] not in listed and t['type'] != 'terminal']
    return commit(state)


def change_workspaces(state, body: Change):
    spaces = state.get('workspaces')
    if body.action == 'workspace-seed':
        if spaces is None:
            state['workspaces'] = {'folders': list(dict.fromkeys(body.folders)), 'order': list(dict.fromkeys(body.items)),
                                   'hidden': list(dict.fromkeys(body.hiddenKeys)), 'baseline': body.baseline}
        else:
            # A folder registered on one device belongs on every device.
            spaces['folders'] = list(dict.fromkeys(spaces['folders'] + body.folders))[:MAX_WORKSPACES]
        return
    spaces = state.setdefault('workspaces', {'folders': [], 'order': [], 'hidden': [], 'baseline': {}})
    if body.action == 'workspace-add':
        if body.cwd and body.cwd not in spaces['folders']:
            spaces['folders'] = (spaces['folders'] + [body.cwd])[-MAX_WORKSPACES:]
        spaces['hidden'] = [k for k in spaces['hidden'] if k != body.key]
    elif body.action == 'workspace-hide':
        if body.key not in spaces['hidden']:
            spaces['hidden'] = (spaces['hidden'] + [body.key])[-MAX_WORKSPACES:]
    elif body.action == 'workspace-restore':
        spaces['hidden'] = [k for k in spaces['hidden'] if k != body.key]
        if body.cwd and body.cwd not in spaces['folders']:
            spaces['folders'] = (spaces['folders'] + [body.cwd])[-MAX_WORKSPACES:]
        if body.items:
            spaces['order'] = list(dict.fromkeys(body.items))[:MAX_WORKSPACES]
    elif body.action == 'workspace-order':
        spaces['order'] = list(dict.fromkeys(body.items))[:MAX_WORKSPACES]
        spaces['baseline'] = body.baseline


def same_tab(tabs, tab):
    """Where this tab already is: the same id, or the same file."""
    return next((i for i, t in enumerate(tabs) if t['id'] == tab['id'] or (tab['type'] != 'browser' and t.get('path') == tab['path'] and t['type'] != 'browser')), -1)


def commit(state, announce=True):
    state['revision'] += 1
    temporary = STATE_FILE.with_suffix('.tmp')
    temporary.write_text(json.dumps(state))
    os.replace(temporary, STATE_FILE)
    if announce:
        from .ws import broadcast
        broadcast({'type': 'session-view', **state})
    return state


def retire_ended(sessions):
    ended = [s for s in sessions if s.get('status') in ('stopped', 'completed') and s.get('online', True)]
    if not ended:
        return
    state = read_state()
    retired = state.setdefault('retired', [])
    changed = False
    for session in ended:
        key = json.dumps([session.get('host') or 'local', session.get('sessionName') or session['id'], session.get('cwd') or '~'], ensure_ascii=False, separators=(',', ':'))
        # A user may deliberately reopen a terminated session to inspect its
        # output. Clean each incarnation once, not on every poll/reconnect.
        marker = json.dumps([key, session.get('createdAt', 0)], ensure_ascii=False, separators=(',', ':'))
        if marker not in retired:
            retired.append(marker)
            state['visibility'][key] = True
            changed = True
    if changed:
        commit(state)
