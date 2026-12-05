from __future__ import annotations

import asyncio
import json
from typing import Set

from fastapi import WebSocket, WebSocketDisconnect

from . import tmux, streamer, commands, push
from .agents import registry
from .auth import verify_ws
from .logger import log
from .namespace import LOCAL, split_id
from .sessions import store, CANONICAL_COLS, CANONICAL_ROWS

clients: Set[WebSocket] = set()
_lock = asyncio.Lock()

# Which remote (host, local_id) each browser ws is currently viewing. Lets us
# tell an agent to drop back to background polling once its last viewer leaves.
_ws_remote: dict[int, tuple[str, str]] = {}
_ws_viewports: dict[int, set[tuple[str, str]]] = {}
# Sessions a browser shows only the bottom of (the conversation view's live
# strip): each snapshot reaches it cut down to the screen rows, not 2000 rows.
_ws_screen_only: dict[int, set[tuple[str, str]]] = {}


def _screen_of(msg: dict) -> dict:
    """A snapshot's current screen as a screen frame (its last `rows` rows; the
    cursor suffix moves relatively from the last row, so it stays correct)."""
    rows = msg.get('data', '').split('\r\n')
    first = max(0, len(rows) - int(msg.get('rows') or 40))
    out = {**msg, 'type': 'screen', 'data': '\r\n'.join(rows[first:])}
    if isinstance(msg.get('wrappedRows'), list):
        out['wrappedRows'] = [row - first for row in msg['wrappedRows'] if row >= first]
    return out


def _screen_only(ws_id: int, msg: dict) -> bool:
    return msg.get('type') == 'snapshot' and split_id(msg.get('id', '')) in _ws_screen_only.get(ws_id, ())


def _for(ws_id: int, msg: dict) -> dict:
    return _screen_of(msg) if _screen_only(ws_id, msg) else msg


# Per-session frame types: heavy and only meaningful to a client actually
# viewing that session. Everything else (status/aiState/info/spawned/removed/
# title/…) is lightweight and drives the sidebar for every client, so it fans
# out to all. Routing screen/snapshot avoids shipping one session's multi-KB
# frames to browsers looking at a different session (or on mobile data).
_ROUTED_TYPES = frozenset({"screen", "snapshot"})


def _viewers_of(pid: str) -> list[WebSocket]:
    """The connected browsers currently viewing session `pid` (browser-facing,
    possibly host-prefixed id)."""
    host, local_id = split_id(pid)
    by_wsid = {id(ws): ws for ws in clients}
    out: list[WebSocket] = []
    if host == LOCAL:
        for wsid in streamer.local_viewers(local_id):
            ws = by_wsid.get(wsid)
            if ws is not None:
                out.append(ws)
    else:
        for wsid, rem in _ws_remote.items():
            if rem == (host, local_id):
                ws = by_wsid.get(wsid)
                if ws is not None:
                    out.append(ws)
    for wsid, views in _ws_viewports.items():
        if (host, local_id) in views and wsid in by_wsid and by_wsid[wsid] not in out:
            out.append(by_wsid[wsid])
    return out


def broadcast(msg: dict):
    if msg.get('type') == 'status' and msg.get('status') in ('stopped', 'completed'):
        try:
            from .routes_session_view import retire_ended
            session = store.get(msg.get('id', ''))
            records = [session.to_dict()] if session else [s for s in registry.mirror() if s['id'] == msg.get('id')]
            retire_ended([{**s, 'status': msg['status']} for s in records])
        except Exception as exc:
            log.warning('Automatic session cleanup failed: %s', exc)

    # Fire an OS push on attention transitions (waiting/completed) for both local
    # and remote sessions — every state change funnels through here.
    try:
        push.maybe_push(msg)
    except Exception as e:
        log.debug("push hook failed: %s", e)
    data = json.dumps(msg)
    targets = _viewers_of(msg.get("id", "")) if msg.get("type") in _ROUTED_TYPES else clients
    dead = []
    screen = None
    for ws in list(targets):
        try:
            if ws.client_state.name == "CONNECTED":
                payload = data
                if _screen_only(id(ws), msg):
                    screen = screen or json.dumps(_screen_of(msg))
                    payload = screen
                asyncio.create_task(_safe_send(ws, payload))
        except Exception as e:
            log.debug("broadcast: dropping dead client: %s", e)
            dead.append(ws)
    for ws in dead:
        clients.discard(ws)

    if msg.get('type') in {'spawned', 'removed', 'status', 'aiState', 'info', 'cwd', 'activity', 'host-connection', 'task-summary'}:
        try:
            from .session_state import snapshot
            broadcast(snapshot())
        except (OSError, ValueError):
            log.warning('Shared session state could not be synchronized')


async def _safe_send(ws: WebSocket, data: str):
    try:
        await ws.send_text(data)
    except Exception as e:
        log.debug("ws send failed (client dropped): %s", e)
        clients.discard(ws)


async def handle_ws(ws: WebSocket):
    await ws.accept()
    if not verify_ws(ws):
        # Accept-then-close so the client sees the 4401 application close code
        # (closing pre-accept becomes an HTTP 403 the browser can't read).
        await ws.close(code=4401)
        return
    async with _lock:
        clients.add(ws)

    # Send current state
    try:
        await ws.send_text(json.dumps({
            "type": "sessions",
            "sessions": [s.to_dict() for s in store.all()] + registry.mirror(),
        }))

        from .session_state import snapshot
        await ws.send_text(json.dumps(snapshot()))

        from .routes_session_view import get_state
        await ws.send_text(json.dumps({'type':'session-view', **(await get_state())}))

        titles = store.titles
        if titles:
            await ws.send_text(json.dumps({"type": "titles", "titles": titles}))

        # Replay remote sessions from connected agents (mirror) so a browser
        # connecting after an agent sees its sessions. ids are already prefixed.
        remote_titles = registry.mirror_titles()
        if remote_titles:
            await ws.send_text(json.dumps({"type": "titles", "titles": remote_titles}))
    except Exception as e:
        log.debug("ws initial state send failed: %s", e)

    # Message loop
    try:
        while True:
            raw = await ws.receive_text()
            msg = json.loads(raw)
            await _handle_msg(msg, ws)
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("ws message loop crashed")
    finally:
        async with _lock:
            clients.discard(ws)
        streamer.remove_client(id(ws))
        _ws_screen_only.pop(id(ws), None)
        await _release_remote(id(ws))
        for host in {h for h, _ in _ws_viewports.pop(id(ws), set()) if h != LOCAL}:
            await registry.send(host, {'type':'viewport-release', 'id':'', 'wsId':id(ws)})


async def _handle_msg(msg: dict, ws: WebSocket):
    msg_type = msg.get("type", "")
    host, local_id = split_id(msg.get("id", ""))
    from . import session_activity
    context = await session_activity.prepare_input(msg.get('id', ''), msg.get('text', '')) if msg_type in ('input', 'paste') else None

    if msg_type == 'session-sync':
        from .session_state import snapshot
        from .routes_session_view import get_state
        await ws.send_text(json.dumps(snapshot()))
        # The shared view holds every workspace's tabs; a page that already has
        # this revision doesn't need it again every 15 s.
        view = await get_state()
        if view['revision'] != msg.get('viewRevision'):
            await ws.send_text(json.dumps({'type': 'session-view', **view}))
        return

    if msg_type == 'screen-only':
        views = _ws_screen_only.setdefault(id(ws), set())
        if msg.get('on'):
            views.add((host, local_id))
        else:
            views.discard((host, local_id))
        return

    # `active` needs cross-host coordination (only one fast-polled session per
    # machine), so it's handled specially rather than blindly forwarded.
    if msg_type == "active":
        await _handle_active(host, local_id, ws)
        return

    if msg_type in ('viewport', 'viewport-release'):
        views = _ws_viewports.setdefault(id(ws), set())
        if msg_type == 'viewport':
            views.add((host, local_id))
        else:
            views.discard((host, local_id))

    if msg_type == 'desktop-width':
        # One width for every session on every machine.
        for agent in registry.all_hosts():
            await registry.send(agent['host'], msg)

    if host != LOCAL:
        # Remote session — forward the command to its agent with the bare id.
        m = dict(msg)
        m["id"] = local_id
        if msg_type in ('viewport', 'viewport-release'):
            m["wsId"] = id(ws)
        if await registry.send(host, m):
            session_activity.finish_input(context)
        return

    async def reply(m: dict):
        try:
            await ws.send_text(json.dumps(_for(id(ws), m)))
        except Exception as e:
            log.debug("ws reply failed: %s", e)

    m = dict(msg)
    m["id"] = local_id
    await commands.apply_command(store, streamer, tmux, m, reply=reply, ws_id=id(ws))
    session_activity.finish_input(context)


async def _handle_active(host: str, local_id: str, ws: WebSocket):
    """Switch the active (fast-polled) session, coordinating across machines.

    Each browser ws is tracked independently on the owning agent via its hub
    ws_id (sent as `wsId`), so two browsers viewing different sessions on the
    same host each get their own 80 ms poll instead of clobbering one slot.
    """
    ws_id = id(ws)

    async def reply(m: dict):
        try:
            await ws.send_text(json.dumps(_for(id(ws), m)))
        except Exception as e:
            log.debug("ws reply failed: %s", e)

    prev = _ws_remote.pop(ws_id, None)
    new_remote = (host, local_id) if (host != LOCAL and local_id) else None

    # Demote this browser's previous remote view on its owning agent (per-ws).
    if prev and prev != new_remote:
        await registry.send(prev[0], {"type": "active", "id": "", "wsId": ws_id})

    if host == LOCAL:
        # Local session (or deactivate when local_id == ""). set_active + snapshot.
        await commands.apply_command(
            store, streamer, tmux,
            {"type": "active", "id": local_id}, reply=reply, ws_id=ws_id,
        )
    else:
        # Viewing a remote session: this ws has no local active session.
        streamer.set_active(None, ws_id=ws_id)
        if new_remote:
            _ws_remote[ws_id] = new_remote
            await registry.send(host, {"type": "active", "id": local_id, "wsId": ws_id})


async def _release_remote(ws_id: int):
    """A browser disconnected — deactivate the remote session it was viewing."""
    prev = _ws_remote.pop(ws_id, None)
    if prev:
        await registry.send(prev[0], {"type": "active", "id": "", "wsId": ws_id})


async def resume_active_for_host(host: str):
    """After an agent (re)connects, resume fast-polling the sessions browsers are
    currently viewing on it — the agent starts with no active state."""
    for ws_id, (h, local_id) in list(_ws_remote.items()):
        if h == host:
            await registry.send(host, {"type": "active", "id": local_id, "wsId": ws_id})
