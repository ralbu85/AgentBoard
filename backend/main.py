import asyncio
import mimetypes
import re
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Response
from fastapi.responses import FileResponse

from . import config, streamer, tunnel, push
from .logger import log
from .sessions import store
from .routes_session import router as session_router
from .routes_session_view import router as session_view_router
from .routes_session_state import router as session_state_router
from .routes_conversation import router as conversation_router
from .routes_browser import router as browser_router
from .routes_desktop import router as desktop_router
from .routes_notebook import router as notebook_router
from .notebooks import manager as notebook_manager
from .browser import manager as browser_manager
from .routes_file import router as file_router
from .routes_preview import router as preview_router
from .routes_tex import router as tex_router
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
    await browser_manager.shutdown()
    await transcriber.stop()
    await streamer.stop_all()
    await tunnel.stop()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)
app.add_middleware(OriginGuard)       # inside the audit, so refusals are logged
app.add_middleware(AuditMiddleware)

app.include_router(session_router)
app.include_router(session_view_router)
app.include_router(session_state_router)
app.include_router(conversation_router)
app.include_router(browser_router)
app.include_router(desktop_router)
app.include_router(notebook_router)
app.include_router(file_router)
app.include_router(preview_router)
app.include_router(tex_router)
app.include_router(transcribe_router)
app.add_api_websocket_route("/ws", handle_ws)
app.add_api_websocket_route("/agent-ws", handle_agent_ws)


@app.get("/api/health")
async def health():
    return {"ok": True, "sessions": len(store.sessions)}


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


if _frontend_dist.exists():
    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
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
                return Response(
                    content=static.read_bytes(),
                    media_type=mime,
                    headers={"Cache-Control": "public, max-age=31536000, immutable" if versioned else "no-cache, must-revalidate"},
                )
        return _serve_index()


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
