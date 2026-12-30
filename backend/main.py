import asyncio
import gzip
import mimetypes
import re
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.responses import FileResponse

from . import config, streamer, tunnel, push
from .logger import log
from .sessions import store
from .routes_session import router as session_router
from .routes_session_view import router as session_view_router
from .routes_session_state import router as session_state_router
from .routes_conversation import router as conversation_router
from .routes_ended import router as ended_router
from .routes_briefing import router as briefing_router
from .routes_drop import router as drop_router
from .routes_notebook import router as notebook_router
from .notebooks import manager as notebook_manager
from .routes_file import router as file_router
from .routes_preview import router as preview_router
from .routes_tex import router as tex_router
from .routes_lint import router as lint_router
from .routes_transcribe import router as transcribe_router
from .transcribe import transcriber
from .ws import handle_ws, broadcast
from .agent_ws import handle_agent_ws
from .security_audit import AuditMiddleware, audit
from .auth import OriginGuard

_frontend_dist = Path(__file__).parent.parent / "frontend" / "dist"


@asynccontextmanager
async def lifespan(app: FastAPI):
    store.set_broadcast(broadcast)
    streamer.set_broadcast(broadcast)
    tunnel.set_broadcast(broadcast)
    push.init()

    await store.recover()

    for s in store.all():
        await streamer.start_stream(s.id, s.session_name)

    streamer.start_polling()

    if config.DISCORD_WEBHOOK:
        await tunnel.start()

    if config.PASSWORD == "changeme" and not config.ALLOW_DEFAULT_PW:
        raise RuntimeError(
            "Refusing to start with the default password. Set DASHBOARD_PASSWORD "
            "in .env (or AGENTBOARD_ALLOW_DEFAULT_PW=1 for throwaway local dev)."
        )

    log.info("AgentBoard running on http://localhost:%s", config.PORT)
    audit.write('service.start', result='ready')
    notebook_reaper = asyncio.create_task(notebook_manager.reap())
    yield

    notebook_reaper.cancel()
    await asyncio.gather(notebook_reaper, return_exceptions=True)
    await notebook_manager.shutdown()
    await transcriber.stop()
    await streamer.stop_all()
    await tunnel.stop()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)


class NoStore:
    """An API answer is never kept by a browser unless its route says how."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)

        async def answer(message):
            if message["type"] == "http.response.start" and not any(k.lower() == b"cache-control" for k, _ in message["headers"]):
                message = {**message, "headers": [*message["headers"], (b"cache-control", b"no-store")]}
            await send(message)
        await self.app(scope, receive, answer)


app.add_middleware(NoStore)
app.add_middleware(OriginGuard)       # inside the audit, so refusals are logged
app.add_middleware(AuditMiddleware)

app.include_router(session_router)
app.include_router(session_view_router)
app.include_router(session_state_router)
app.include_router(conversation_router)
app.include_router(ended_router)
app.include_router(briefing_router)
app.include_router(drop_router)
app.include_router(notebook_router)
app.include_router(file_router)
app.include_router(preview_router)
app.include_router(tex_router)
app.include_router(lint_router)
app.include_router(transcribe_router)
app.add_api_websocket_route("/ws", handle_ws)
app.add_api_websocket_route("/agent-ws", handle_agent_ws)


@app.get("/api/health")
async def health():
    return {"ok": True, "sessions": len(store.sessions)}


_compressed: dict[str, tuple[float, bytes]] = {}


def _gzipped(path: Path) -> bytes:
    """A large static file compressed once per version of it."""
    stamp = path.stat().st_mtime
    hit = _compressed.get(str(path))
    if not hit or hit[0] != stamp:
        hit = (stamp, gzip.compress(path.read_bytes(), compresslevel=6))
        _compressed[str(path)] = hit
    return hit[1]


def _serve_index():
    """Always read index.html fresh from disk so deploys take effect immediately."""
    html_path = _frontend_dist / "index.html"
    if not html_path.exists():
        return Response("Not found", status_code=404)
    return Response(
        content=html_path.read_bytes(),
        media_type="text/html",
        headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
    )


async def serve_spa(full_path: str, request: Request):
    if full_path:
        # Contain the resolved path under dist — `..`/encoded-slash traversal
        # (e.g. /..%2f..%2fetc/passwd) would otherwise read arbitrary files
        # unauthenticated, since this route has no auth dependency.
        dist_root = _frontend_dist.resolve()
        static = (_frontend_dist / full_path).resolve()
        if static.is_file() and static.is_relative_to(dist_root):
            mime = mimetypes.guess_type(str(static))[0] or "application/octet-stream"
            # A font folder named with its version never changes, and a Korean
            # page needs dozens of its pieces: fetch them once, not every load.
            parts = static.relative_to(dist_root).parts
            versioned = len(parts) > 2 and parts[0] == "fonts" and re.fullmatch(r"[a-z]+-\d+(\.\d+)+", parts[1])
            # So does a build's asset: its name carries its content's hash.
            versioned = versioned or len(parts) > 1 and parts[-2] == "assets" and re.search(r"-[A-Za-z0-9_-]{8}\.[a-z0-9]+$", parts[-1])
            headers = {"Cache-Control": "public, max-age=31536000, immutable" if versioned else "no-cache, must-revalidate"}
            # The Hangul renderer's 29 MB of WebAssembly goes compressed (11 MB):
            # the gateway compresses text types only.
            if static.suffix == ".wasm" and "gzip" in request.headers.get("accept-encoding", ""):
                headers["Content-Encoding"] = "gzip"
                return Response(content=await asyncio.to_thread(_gzipped, static), media_type="application/wasm", headers=headers)
            return Response(content=static.read_bytes(), media_type=mime, headers=headers)
        # The Hangul editor's page is its own app: missing (not built here), the
        # iframe must fail, not load this app inside itself.
        if full_path.startswith("rhwp-studio/"):
            return Response(status_code=404)
    return _serve_index()


if _frontend_dist.exists():
    app.get("/{full_path:path}")(serve_spa)


def run():
    import uvicorn
    uvicorn.run(
        "backend.main:app",
        host=config.HOST,
        port=config.PORT,
        log_level="warning",
        # permessage-deflate: ANSI snapshots compress ~15x (measured 186KB→12KB).
        # It's the uvicorn/websockets default, but pin it so a future dependency
        # bump can't silently drop it — matters most on mobile data.
        ws_per_message_deflate=True,
    )


if __name__ == "__main__":
    run()
