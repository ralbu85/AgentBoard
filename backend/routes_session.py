import re
import time

from fastapi import APIRouter, Depends, Response, Request, HTTPException

from .auth import verify
from .sessions import store
from .models import (
    LoginRequest, SpawnRequest, InputRequest, KeyRequest, AttachRequest,
    SessionIdRequest, KillRequest, PushSubscribeRequest, PushUnsubscribeRequest, ProfilesRequest,
    ClientErrorRequest, SESSION_NAME_PATTERN,
)
from .logger import log
from .agents import registry
from .namespace import LOCAL, split_id
from . import config, tmux, streamer, commands, ended, push, profiles, session_activity
from .security_audit import audit, peer

router = APIRouter(prefix="/api")


# Per-IP login throttle: { ip: (failed_count, locked_until_ts) }
_LOGIN_FAILS: dict[str, tuple[int, float]] = {}
_LOGIN_MAX_FAILS = 5
_LOGIN_LOCKOUT_S = 60.0


@router.post("/login")
async def login(req: LoginRequest, request: Request, response: Response):
    import hashlib, hmac
    ip = request.client.host if request.client else "?"
    fails, locked_until = _LOGIN_FAILS.get(ip, (0, 0.0))
    now = time.monotonic()
    if locked_until > now:
        audit.write('login', peer=peer(ip), result='throttled')
        retry_after = int(locked_until - now) + 1
        raise HTTPException(status_code=429, detail=f"Too many failed logins; retry in {retry_after}s")
    if locked_until and locked_until <= now:
        # Lockout expired — start fresh so a single typo doesn't immediately re-lock
        fails = 0
        locked_until = 0.0

    token = hmac.new(b"termhub", req.pw.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(token, config.AUTH_TOKEN):
        fails += 1
        locked_until = now + _LOGIN_LOCKOUT_S if fails >= _LOGIN_MAX_FAILS else 0.0
        _LOGIN_FAILS[ip] = (fails, locked_until)
        audit.write('login', peer=peer(ip), result='denied')
        return {"ok": False}

    _LOGIN_FAILS.pop(ip, None)  # Successful login resets the counter for this IP
    audit.write('login', peer=peer(ip), result='accepted')
    response.set_cookie(
        "token", config.AUTH_TOKEN, path="/",
        httponly=True, samesite="lax", secure=config.COOKIE_SECURE,
    )
    return {"ok": True}


@router.get("/workers")
async def workers(_=Depends(verify)):
    # Local sessions carry no host field; the frontend defaults them to "local".
    # Include the remote mirror so initial HTTP and WS snapshots agree.
    return [s.to_dict() for s in store.all()] + registry.mirror()


@router.get("/hosts")
async def hosts(_=Depends(verify)):
    return [{"host": LOCAL, "label": "This machine", "online": True}] + registry.all_hosts()


@router.post("/spawn")
async def spawn(req: SpawnRequest, _=Depends(verify)):
    cmd_msg = {"type": "spawn", "cwd": req.cwd, "cmd": req.cmd, "reqId": req.reqId}
    if req.host != LOCAL:
        ok = await registry.send(req.host, cmd_msg)
        return {"ok": ok}
    new_id = await commands.apply_command(store, streamer, tmux, cmd_msg)
    return {"ok": new_id is not None, "id": new_id}


@router.post("/kill")
async def kill(req: KillRequest, _=Depends(verify)):
    host, local_id = split_id(req.id)
    if host != LOCAL:
        ok = await registry.send(host, {"type": "kill", "id": local_id})
        return {"ok": ok}
    session = store.get(local_id)
    if session and not req.sure and (why := await ended.asks(session)):
        return {"asks": why}
    done = await commands.apply_command(store, streamer, tmux, {"type": "kill", "id": local_id})
    return {"ok": bool(done), "ended": {"id": done["id"], "title": done["title"]} if isinstance(done, dict) else None}


@router.post("/remove")
async def remove(req: SessionIdRequest, _=Depends(verify)):
    host, local_id = split_id(req.id)
    if host != LOCAL:
        ok = await registry.send(host, {"type": "remove", "id": local_id})
        return {"ok": ok}
    ok = await commands.apply_command(store, streamer, tmux, {"type": "remove", "id": local_id})
    return {"ok": ok is not False}


@router.post("/reconnect")
async def reconnect(req: SessionIdRequest, _=Depends(verify)):
    ok = await store.reconnect(req.id)
    if ok:
        s = store.get(req.id)
        if s:
            await streamer.start_stream(req.id, s.session_name)
    return {"ok": ok}


@router.post("/attach")
async def attach(req: AttachRequest, _=Depends(verify)):
    return await _attach(req.sessionName, req.cwd)


async def _attach(name: str, cwd: str):
    alive = await tmux.is_alive(name)
    if not alive:
        return {"ok": False, "error": "Session not found"}
    # Recheck after the await: simultaneous attach requests share one record.
    existing = next((s for s in store.all() if s.session_name == name), None)
    if existing:
        return {"ok": True, "id": existing.id}
    info = await tmux.display_info(name)
    existing = next((s for s in store.all() if s.session_name == name), None)
    if existing:
        return {"ok": True, "id": existing.id}
    s = store.add(name, info.get("cwd") or cwd, info.get("process") or config.DEFAULT_COMMAND)
    await streamer.start_stream(s.id, s.session_name)
    store.broadcast({
        "type": "spawned",
        "id": s.id, "cwd": s.cwd, "cmd": s.cmd,
        "status": s.status, "sessionName": s.session_name,
    })
    return {"id": s.id}


@router.post("/attach-all")
async def attach_all(_=Depends(verify)):
    """Every tmux session on this computer the app doesn't show: one started
    outside the app, or one whose record says it ended while it still runs."""
    live = await tmux.list_sessions()
    known = {s.session_name for s in store.all()}
    attached, skipped = [], 0
    for item in live:
        name = item["sessionName"]
        if name in known:
            continue
        # Session ids and names reach tmux commands; others stay out of the app.
        if not re.fullmatch(SESSION_NAME_PATTERN, name):
            skipped += 1
            continue
        result = await _attach(name, item["cwd"])
        if result.get("id"):
            attached.append(result["id"])
    names = {item["sessionName"] for item in live}
    running = {s.session_name for s in store.all() if s.status == "running"}
    for s in store.all():
        if s.status != "running" and s.session_name in names and s.session_name not in running:
            if await store.reconnect(s.id):
                await streamer.start_stream(s.id, s.session_name)
                running.add(s.session_name)
                attached.append(s.id)
    return {"attached": attached, "skipped": skipped, "live": len(names)}


@router.post("/input")
async def input_text(req: InputRequest, _=Depends(verify)):
    context = await session_activity.prepare_input(req.id, req.text)
    host, local_id = split_id(req.id)
    if host != LOCAL:
        ok = await registry.send(host, {"type": "input", "id": local_id, "text": req.text})
        result = session_activity.finish_input(context) if ok else None
        return {"ok": ok, **({'sessionState': result} if result else {})}
    try:
        await commands.apply_command(store, streamer, tmux, {"type": "input", "id": local_id, "text": req.text})
    except (tmux.TmuxInputError, ValueError) as exc:
        raise HTTPException(503, str(exc)) from exc
    result = session_activity.finish_input(context)
    return {"ok": True, **({'sessionState': result} if result else {})}


@router.post("/paste")
async def paste_text(req: InputRequest, _=Depends(verify)):
    """Legacy Send endpoint: submit the entire pasted block once."""
    context = await session_activity.prepare_input(req.id, req.text)
    host, local_id = split_id(req.id)
    if host != LOCAL:
        ok = await registry.send(host, {"type": "paste", "id": local_id, "text": req.text})
        result = session_activity.finish_input(context) if ok else None
        return {"ok": ok, **({'sessionState': result} if result else {})}
    try:
        await commands.apply_command(store, streamer, tmux, {"type": "paste", "id": local_id, "text": req.text})
    except (tmux.TmuxInputError, ValueError) as exc:
        raise HTTPException(503, str(exc)) from exc
    result = session_activity.finish_input(context)
    return {"ok": True, **({'sessionState': result} if result else {})}


@router.post("/key")
async def send_key(req: KeyRequest, _=Depends(verify)):
    host, local_id = split_id(req.id)
    if host != LOCAL:
        ok = await registry.send(host, {"type": "key", "id": local_id, "key": req.key})
        return {"ok": ok}
    await commands.apply_command(store, streamer, tmux, {"type": "key", "id": local_id, "key": req.key})
    return {"ok": True}


@router.get("/capture")
async def capture(id: str, _=Depends(verify)):
    """Full scrollback of a session as plain text — for the client's "open full
    log" view, which sidesteps the ~2000-line snapshot cap the terminal streams.
    Local sessions only (a remote capture would need an agent round-trip)."""
    if len(id) > 128:
        raise HTTPException(status_code=422, detail="id too long")
    host, local_id = split_id(id)
    if host != LOCAL:
        return {"ok": False, "error": "원격 세션은 전체 로그를 아직 지원하지 않습니다"}
    s = store.get(local_id)
    if not s:
        return {"ok": False, "error": "세션을 찾을 수 없습니다"}
    # -S -<limit> with no -E → entire scrollback + the current screen, in order.
    # ansi=False: readable plain text for the viewer/search (no escape codes).
    text = await tmux.capture_pane(s.session_name, lines=config.HISTORY_LIMIT, ansi=False)
    return {"ok": True, "text": text}


@router.get("/config")
async def get_config(_=Depends(verify)):
    return {"basePath": config.BASE_PATH, "favorites": config.FAVORITES,
            "defaultCommand": config.DEFAULT_COMMAND}


@router.get("/profiles")
async def get_profiles(_=Depends(verify)):
    return {"profiles": profiles.load()}


@router.put("/profiles")
async def put_profiles(req: ProfilesRequest, _=Depends(verify)):
    profiles.save([p.model_dump() for p in req.profiles])
    return {"ok": True, "profiles": profiles.load()}


@router.get("/push/key")
async def push_key(_=Depends(verify)):
    return {"key": push.public_key()}


@router.post("/push/subscribe")
async def push_subscribe(req: PushSubscribeRequest, _=Depends(verify)):
    push.subscribe({"endpoint": req.endpoint, "keys": req.keys, "expirationTime": req.expirationTime})
    return {"ok": True}


@router.post("/push/unsubscribe")
async def push_unsubscribe(req: PushUnsubscribeRequest, _=Depends(verify)):
    push.unsubscribe(req.endpoint)
    return {"ok": True}


@router.post("/perf")
async def perf(_=Depends(verify)):
    # No-op sink; accepts no body (an untyped dict body was an unbounded-payload
    # footgun and the endpoint does nothing with it).
    return {"ok": True}


@router.post("/client-error")
async def client_error(req: ClientErrorRequest, _=Depends(verify)):
    # A view that failed to draw in a page (its error boundary caught it): the
    # server log is where it can be read without the reader's browser console.
    log.warning("page error in %s: %s\n%s", req.where, req.message, req.stack)
    return {"ok": True}
