# AgentBoard

Browser-based dashboard for managing multiple AI terminal sessions via tmux.

## Architecture

**Backend**: FastAPI + uvicorn (Python 3.12)
**Frontend**: React 19 + xterm.js 5.5 + Zustand + Vite + CodeMirror 6
**Proxy**: nginx on port 12019 → backend on port 3002
**Terminal**: tmux sessions, capture-pane polling (80 ms active, 2 s background)

### Multi-machine (Hub + Agent)
AgentBoard aggregates tmux sessions from several PCs in one dashboard. The existing
backend is the **hub** (serves browsers). Each remote PC runs a lightweight **agent**
(`agent/`) that dials OUTBOUND to the hub (`/agent-ws`) — works behind NAT. The agent
reuses the backend's `tmux`/`sessions`/`streamer`/`state_detector` modules in its own
process, so each agent has its own private module globals (no cross-process sharing).
The hub is a pure relay for remote hosts: it never runs streamer/tmux for a remote id.

- Hub-local sessions keep bare ids (`"3"`), host implicitly `"local"` — unchanged.
- Remote sessions are exposed to browsers as `"<host>:<localId>"` (e.g. `office:3`).
- ID translation happens in exactly two places: ingest (`agent_ws` → `namespace.prefix_msg`)
  and egress (`ws`/`routes_session` → `namespace.split_id`).
- Agent↔hub protocol = the existing browser protocol verbatim; the hub just adds a
  `host` tag on ingest. New control frames: `register`/`register-ack`/`ping`/`pong`.
- Adding a machine: on the remote PC, clone repo + venv, then `agent/start-agent.sh`
  with `AGENT_HUB_URL`, `AGENT_TOKEN`, `AGENT_HOST_ID`, `AGENT_HOST_LABEL`.

### Backend (`backend/`)
- `main.py` — FastAPI app, lifespan, static file serving (no-cache on all assets)
- `agents.py` — AgentRegistry: connected agents + per-host session mirror (hub only)
- `agent_ws.py` — `/agent-ws` endpoint: register/token auth, ingest relay (hub only)
- `commands.py` — `apply_command(store, streamer, tmux, msg)`: single mutation point
  shared by the hub's local path and every agent
- `namespace.py` — `split_id`/`prefix_id`/`prefix_msg` for cross-machine session ids
- `config.py` — .env loading, auth token, project root
- `auth.py` — Cookie-based auth (HMAC-SHA256), per-IP login throttling
- `logger.py` — structured logging (no `print`, no silent `except`)
- `sessions.py` — SessionStore: spawn / kill / remove / recover tmux sessions
- `streamer.py` — pipe-pane FIFO streaming + capture-pane polling + state detection
- `state_detector.py` — idle / working / waiting detection from terminal output
- `tmux.py` — async tmux command wrappers
- `screen_guard.py` + `bin/claude` — a session's `claude` runs behind this relay, which keeps the rows Claude Code's repaints erase (stdlib only, its own process)
- `ws.py` — WebSocket endpoint, auth check, message routing, broadcast
- `conversations.py` + `routes_conversation.py` — an agent's transcript as the 대화 view shows it (messages, one-line tool runs, commands), read from where the last read ended; the session's transcript comes from `task_titles.exact_source`; `antigravity.py` reads Antigravity's (`agy`) conversations, SQLite files of protobuf steps
- `routes_session_view.py` — what every device shows the same: session-tab visibility/order, each workspace's other open tabs, the workspace list, and the last tab picked anywhere (`.session-view.json`)
- `routes_session.py` — REST: login, workers, spawn, kill, input, key, health
- `routes_file.py` — REST: browse, files, read / write / upload (path-traversal safe)
- `routes_preview.py` — read-only files of a previewed HTML page's project, under a signed expiring token (the sandboxed iframe has no cookie)
- `routes_tex.py` — a LaTeX file's main file and PDF, and where a spot of that PDF is in the source and back, from the SyncTeX map (`synctex` CLI); answered only for a map from the PDF's own compile, its lines followed into the source edited since through the copy the compile left
- `routes_transcribe.py` + `transcribe.py` — voice input: the recording is written out by one Whisper worker (`whisper_worker.py`, run with another Python), loaded on first use and stopped when idle
- `tunnel.py` — Cloudflare tunnel (optional)
- `push.py` — Web Push (VAPID): fires an OS notification when a session goes
  `waiting`/`completed`; subscriptions persisted, deduped per session
- `models.py` — Pydantic request models with length limits

### Frontend (`frontend/src/`)
- `App.tsx` — root, login flow, layout
- `main.tsx` — entry point
- `store.ts` — Zustand state (sessions, activeId, titles, toasts); `sharedTabs.ts` — a tab as every device opens it, and merging another device's changes into this one's tabs
- `ws.ts` — WebSocket singleton with exponential-backoff reconnect
- `api.ts` — REST API fetch wrappers
- `markdown.ts` — marked + KaTeX inline rendering
- `sanitize.ts` — DOMPurify wrapper for `dangerouslySetInnerHTML`
- `toasts.ts` — toast helpers
- `appUpdate.ts` — notices that a deploy replaced the build this page runs and offers a reload (saves open files first)
- `transfers.ts` — every upload of the page in one queue (in pieces, resumed after a dropped connection) and the two ways to download (`downloadFile`, `downloadText`); `components/Transfers.tsx` shows it at the top of the notification column
- `types.ts`, `globals.d.ts` — shared types
- `components/Terminal/`
  - `TerminalManager.ts` — xterm.js lifecycle, mobile scroll, snapshot/screen application
  - `TerminalPane.tsx` — terminal container + scroll-to-bottom button; an agent session opens on 대화 (`ConversationView.tsx`) with the terminal's live bottom under it (`TerminalTail.tsx`, `terminalTail.ts`), which also takes the keyboard
  - `InputCard.tsx` — input textarea + quick keys (a desktop folds them behind ⌨, remembered in `agentboard.input.keys`; phones always show them), and 🎤 on desktop (`voiceInput.ts`: records, sends to `/api/transcribe`, puts the words at the caret)
- `components/Sidebar/` — session list with filter, mobile overlay
- `components/Viewer/` — split layout, code editor, file content, PDF, Jupyter notebook (runs cells; markdown cells edit where they are rendered), resizer
  - `DocSurface.tsx` — every text file tab (code, LaTeX, HTML, Markdown/Quarto): one toolbar (the file's kind mark, 보기 / 편집 / 나란히 / 원본, ↶, save state), one disk banner; a format only supplies its rendered view through `DocEdit`. Notebooks reuse its toolbar pieces and modes
  - `docSync.ts` — the one save policy: autosave (1 s after typing, at once on a committed edit), disk follow via `/api/file-stat`, conflict handling; `useFileChanges` reloads PDFs/images
  - `HtmlPreview.tsx` — HTML rendered view (sandboxed iframe, click-to-edit text); `htmlSource.ts` — parse5 source mapping for preview edits (lazy chunk); `htmlPreviewRuntime.ts` — the script injected into the iframe
  - `TexPdf.tsx` — a LaTeX file's rendered view: the PDF made from its document (`/api/tex-project`), a click on either side showing the other through SyncTeX (`/api/synctex/*`); `TexOutline.tsx` + `texOutline.ts` — the source's outline beside it (sections, abstract, appendix, references, `\input`s, and figures/tables by caption)
  - `MarkdownPreview.tsx` — Markdown/Quarto rendered view: click a paragraph, heading or list item to edit its text where it is rendered (other blocks and 원문 open the block's own markdown); `markdownBlocks.ts` — block → source-range map, Quarto rendering (front matter, callouts, columns, cells, includes, saved outputs) and block edits; `quartoSources.ts` — loads a Quarto document's includes and last run; `markdownEnhance.ts` — code colours and Mermaid diagrams; `markdownInline.ts` — a block's inline pieces (text / formatting / atoms) and their source, for editing it rendered
- `components/SpawnModal/` — new-session dialog
- `fileKinds.ts` + `components/KindMark.tsx` — what kind a file is (TEX, PDF, MD …, one colour per family), marked the same in the explorer, tabs and toolbars
- `components/FilePanel.tsx` — file browser; the one place files go up (⬆ in its header or on a folder's row, or dropped on a folder) and the row's ⬇
- `components/PdfViewer.tsx` — PDF rendering (pdfjs-dist, lazy-loaded) with selectable text (`pdfText.ts`) and memos (`pdfMemos.ts`): highlight a passage or draw an area, write the memo where it is, list them, 채팅에 넣기 (`Viewer/memoChat.tsx`, shared with text files)
- `components/Header.tsx` — status bar, + New
- `components/Login.tsx` — password login
- `components/Toaster.tsx` — toast container

## Commands

```bash
# Setup
cd /workspace/BALAB_Prof/agentboard
backend/.venv/bin/pip install -r backend/requirements.txt
cd frontend && npm install

# Build + restart (production)
./deploy.sh                                 # builds frontend, restarts server, polls /api/health

# Backend only
./start.sh

# Frontend dev with HMR (proxies API to :3002)
cd frontend && npm run dev

# E2E screen-fidelity test (needs the server running): spawns a real session,
# collects real WS frames, replays them through headless xterm.js, and
# byte-compares against tmux (visible area, burst scrollback, CJK/emoji, cursor)
./tools/fidelity/run.sh
```

## Key Design Decisions

### Terminal Output
- `writeScreen` (capture-pane polling 80 ms) — overwrites visible area in-place with `\x1b[H` + lines + `\x1b[J`
- `writeStream` (pipe-pane FIFO) — **disabled on client** because raw escape sequences destroy scrollback
- `writeSnapshot` (capture-pane -S -2000) — one-time on session switch, **applied atomically** (single `terminal.write` of full payload)
- When user scrolls up: writeScreen still runs but **preserves scroll position** via saved scrollTop
- Adaptive cadence: active session = 80 ms, background sessions = 2 s

### Mobile (CRITICAL)
- Mobile uses a native text/scroll document; desktop retains xterm.
- Never restore synthetic momentum, relocate xterm internal DOM, or send swipe gestures to the PTY.
- Native iPhone selection/menu stays enabled. Copy maps visual wrapping back to source text.
- Enter in the phone input adds a newline; only Send submits.
- Mobile never resizes the shared PTY or automatically shrinks the font.
- Agent sessions read from their transcript (대화) by default on every device; the terminal is one click away.
- See `docs/terminal-viewports.md` for source limitations and verification status.
- All browsers, including demos/tests, must follow `AGENTS.md`: non-root and sandbox enabled.

### Caching
- All assets: `Cache-Control: no-cache, no-store, must-revalidate`, except a font folder named with its version (`fonts/pretendard-1.3.9/`): a Korean page needs dozens of Pretendard's pieces (unicode-range subsets), so the server marks them cacheable for a year. A new version goes in a new folder. The nginx gateway on this box still adds `no-store` to every response (`port_12019.conf`), so until its `location` exempts that folder a page fetches them again on each load (~670 KB, 25 of 92 pieces, for a typical Korean page).
- Fixed filenames (`app.js`, `index.css`) — no content hashes
- Cache-bust via `?v=<timestamp>` injected by `deploy.sh`
- **NEVER add client-side `setTimeout` auto-reload** — loops on slow mobile

### Server Startup
- Always run from project root: `cd /workspace/BALAB_Prof/agentboard && python -m backend.main`
- `start.sh` and `deploy.sh` handle this — use them, don't invent commands
- Module name is `backend.main` (no `v3.` prefix — legacy)
- `deploy.sh` polls `/api/health` for readiness, doesn't `sleep`

### Concurrency
- `spawn()` reserves the session id **synchronously** before the first await — fixes a race that produced duplicate ids
- WebSocket reconnect uses **exponential backoff** — naive reconnect floods on outage
- WebSocket upgrade authenticates the cookie — never trust the connection

### Security
- Pydantic models on every endpoint with explicit length limits
- Path traversal blocked in file API (resolved path must stay under project root)
- tmux `pipe-pane` shell command is **defanged** — session ids/paths are validated, not interpolated raw
- HTML through `dangerouslySetInnerHTML` is sanitized via `sanitize.ts` (DOMPurify)
- Login throttled per IP

## Pitfalls — don't repeat these

> Each entry comes from an actual bug or scope decision. Read before "improving" the relevant area.

### Terminal / rendering
- **Don't apply snapshots incrementally.** Stacks the scrollback every switch. Build the full payload, write once.
- **Don't pipe raw `pipe-pane` output to xterm.** Escape sequences shred the scrollback. We poll `capture-pane` instead.
- **Don't `screen`-broadcast (visible-only) when scrollback grew between polls.** `capture-pane -S 0` only sees the post-burst viewport, so anything that scrolled off during a fast burst (`cat largefile`) vanishes from the client. `_poll_active` re-snapshots when scrollback grows. Stream-style append doesn't work here either — it duplicates already-visible lines and leaves cursor in the wrong row. Atomic snapshot is the only correct option.
- **Don't trust `#{history_size}` as the scrollback-growth signal.** At the history-limit cap tmux trims the oldest lines in *batches*, so the size oscillates and even **shrinks** while new lines keep scrolling in (measured: 1964→1865 right after 500 new lines) — size-only detection silently drops the last burst. `_poll_active` compares the last 5 scrollback lines (`capture-pane -S -5 -E -1`) as the primary signal; trims eat the top, so the bottom only changes on real growth.
- **Don't re-broadcast growth snapshots unthrottled.** While a session streams, history grows on nearly every 80 ms poll — unthrottled that's a full 2000-line ANSI snapshot per poll. `SNAPSHOT_MIN_INTERVAL` (0.5 s) gates them; cheap `screen` frames keep the visible area fresh in between. Keep the growth baseline unchanged while throttled so the growth is retried, not lost.
- **Don't apply a snapshot while the user is scrolled up.** `writeSnapshot` erases the whole buffer (`\x1b[3J`) and pins to bottom — during streaming that yanks the reader to the bottom every snapshot ("scroll is broken"). `TerminalManager` defers the *latest* snapshot while `isScrolledUp` and flushes it when the viewport returns to the bottom (writeScreen / scrollToBottom / TerminalPane's 300 ms poll).
- **`alternate-screen off` blocks the alt-screen *exit* sequence too — a pane already inside gets STUCK.** Restarting the app does NOT help: the old app's leave-alt sequence is ignored, `#{alternate_on}` stays 1, and the relaunched app renders into the alt grid where scrollback never accumulates ("exit하고 재시작해도 스크롤 안 됨"). Fix: while a pane reports alt-screen, the streamer grants a window-*local* `alternate-screen on` so the app's eventual exit is honored, then removes the override once it leaves (re-blocking entry) — see `_update_info` / `tmux.allow_alt_screen_exit`. Every stuck pane converges at its app's next exit.
- **A user's `.bashrc` `cd` overrides the spawn cwd for `bash` sessions.** `tmux new-session -c <folder> bash` starts bash in the folder, then `.bashrc` runs and can `cd` elsewhere — the `-c` flag is fine, don't debug tmux. On this box `/root/.bashrc` had an unconditional `cd /workspace`; it's now guarded with `[ "$PWD" = "$HOME" ]` (machine config, not in this repo). `claude`-profile spawns are unaffected (`sh -c` doesn't read `.bashrc`).
- **Don't fight xterm's touch handlers — disable them.** `pointer-events: none` on `.xterm*` and ride your own.
- **Keep the sidebar key out of the terminal.** Ctrl+B opened and closed the sidebar, and xterm also sent it to the session as `^B`. Claude Code 2.1.322+ binds Ctrl+B to "move this conversation to the background". On 2026-11-13 this happened twice in term-275 (05:30 and 06:30 UTC). The conversation went to Claude Code's background daemon, and the pane showed its agents list ("세션이 초기화"). The terminal's key handler now drops Ctrl/⌘+B (`isSidebarKey`), so Claude Code's own Ctrl+B is not available from an AgentBoard terminal. ← at Claude Code's prompt also opens that list. That is Claude Code's own setting (`leftArrowOpensAgents`, on by default, "← opens agents" in `/config`), and Esc there returns to the conversation.
- **Mobile copy is manual — native selection is off.** With `pointer-events:none` there's no long-press-select, so copy is bespoke: a stationary 500 ms long-press on `.xterm-wrap` copies the logical line under the finger (`_logicalLineAt` joins xterm's `isWrapped` continuation rows so a wrapped URL copies whole); a real touchmove (>10 px) cancels it as a scroll. A `⧉ 복사` button copies the visible screen. Clipboard writes go through `copyText` (navigator.clipboard + hidden-textarea/`execCommand` fallback — `navigator.clipboard` is undefined on plain-HTTP LAN).
- **Don't trust Playwright/CDP touch direction.** It's inverted vs real devices. Verify on a phone.
- **Don't tune polling globally.** Adaptive only — active fast, background slow.
- **Route `screen`/`snapshot` to viewers, broadcast the rest to all.** `ws.broadcast` sends per-session frames only to browsers viewing that id (`_viewers_of` → `streamer.local_viewers` / `_ws_remote`); a busy session's multi-KB frames otherwise ship to every connected browser (mobile data). Grid mode is unaffected — non-focused tiles refresh via `resync`'s *direct reply*, not broadcast. Lightweight frames (status/aiState/info/spawned/removed/title) still fan out to all — the sidebar needs them.
- **Cap live xterm instances (LRU) — each holds a ~10k-line buffer (~6-10 MB).** Visiting many sessions leaves them all resident until the phone force-reloads the tab. `TerminalManager._evict` keeps `MAX_LIVE_TERMINALS` (mobile 4 / desktop 12) most-recently-used, disposing the rest; a disposed session rebuilds from its next snapshot on re-open. NEVER evict the active session or a mounted/visible tile (grid shows several) — the eviction loop skips both.
- **Deep scrollback beyond the streamed snapshot goes through `/api/capture`, not a bigger snapshot.** xterm can't prepend to its buffer and a larger `SNAPSHOT_HISTORY` bloats every frame, so "전체 로그" fetches the full `capture-pane -S -<HISTORY_LIMIT>` as plain text and opens it in the viewer (`openLogTab`, ephemeral `log:` id, never persisted). Desktop + local sessions only — the viewer isn't mounted on mobile and a remote capture would need an agent round-trip.
- **`capture-pane` carries NO cursor position — send it separately or typing lands wrong.** A frame rendered from capture alone leaves the client cursor at the end of the content, not where tmux's pane cursor is (desktop direct-typing then edits at the wrong column). `tmux.capture_with_cursor` chains `display-message #{cursor_x};#{cursor_y};#{cursor_flag}` onto the SAME capture invocation (no extra subprocess) and `streamer._cursor_suffix` appends a RELATIVE move (`\r`, CUU/CUD, CUF) after the frame — relative so the one suffix is correct for both `screen` frames and snapshots regardless of client row count. A cursor move with no content change still counts as a change (arrowing a prompt).
- **Load `@xterm/addon-unicode11` — it's installed but inert without `unicode.activeVersion='11'`.** xterm's default width table disagrees with tmux on some emoji; every box-drawing border after a mismeasured glyph shifts right (Claude Code UI is emoji-heavy). Two lines in `TerminalManager.create`.
- **Never resize a running session — fit the display to it.** Every width change damages its history beyond repair. Claude Code clears the screen and draws the end of the conversation again from its top (measured on 2.1.322: `\x1b[H`, 40× `\x1b[2K`, then ~60 rows), leaving a cut-off old copy above. tmux re-wraps every row printed wider than the new width. Claude Code's own erase then miscounts those rows, so in the sessions captured on 2026-11-12 the tables above came out cut off, overwritten by other text and missing their right edge, in copies drawn at 164, 202 and 236 columns. Every one of those sessions had been resized. Sessions whose width never changed had no broken tables. Each fix that only resized less (shared width, split panes fitting their own width, a 10% margin) still broke tables ("매번 표가 깨져").
  - A session now gets its width once, at spawn: the width of the desktop window in use, or the newest session's width before any desktop reports. tmux creates it at that size (`new-session -x -y`); started at 80×24 and resized a moment later, Claude Code could already have drawn its first screen.
  - The damage is not only to tables ("계속 짤리고 깨진다"). On 2026-11-12, the server running before this change had moved the sessions from 131 to 240 columns. Afterwards, term-23's history was missing a report's first section (6 lines, still in the transcript). It also had one block of output twice with leftovers of wider lines between the copies, and a sentence split over three rows ("창마다 / 해상도 / 가 다르다"). Long answers are hit in their middle ("긴 출력이 나올 때 중간에 깨진다"): a redraw damages what is near the top of the 40-row screen, and for an answer taller than the screen that is its middle. On a private tmux socket, Claude Code 2.1.323 printed a 75-row answer whole at a fixed 131×40. Widening it to 240 then printed 3 of its lines twice, and narrowing it back printed 14 twice.
  - `viewport` only registers a viewer, so frames are routed to it. Nothing aligns sessions in the background.
  - Each viewer adapts instead. A desktop pane within 10% of the session's width scales the grid, and a wider one leaves a margin. A narrower pane shows the output re-wrapped to its own width, as a phone does (`_paintPane`: `reflowFrame` in `pane` mode keeps table columns side by side; rows are written again from the first one that changed).
  - Checked on the captures of 32 live sessions: the narrow-pane view adds no broken table. On 12 of them, updating row by row ends exactly where a full redraw does.
  - Damage written before this change stays in those sessions' history; the repairs below still apply to it.
- **A fixed width does not stop every loss: Claude Code also repaints after a compaction.** On 2026-11-13, after the deploy above, term-275 never changed from 144×40. It still lost 8 rows from a finished answer: a paragraph and the top of a table ("이렇게 잘린다고"). They were lost when Claude Code compacted while idle, about 55 minutes after the answer (`Compacted while idle`). Its repaint erases the screen in place: `\x1b[H`, then 40× `\x1b[2K\x1b[1B`, with no `\x1b[2J` and nothing scrolled into history. It then draws the last screenful again. The compaction notice adds ~9 rows above the prompt, so the rows that were at the top of the screen are not drawn again. They are gone from tmux, though the transcript (대화) still has them. In the same session, a gap also sits at the screen top at another idle compaction. On a private socket at a fixed 144×40, `/compact` after a long answer erased Part B and B01–B10 the same way.
  - The streamer can't help: tmux has applied the bytes before it sees them. So a session's `claude` runs behind `screen_guard.py`. `tmux.session_env` puts `backend/bin` first on PATH, and its `claude` starts the guard when stdin and stdout are the pane's terminal; in a pipe or script it runs the real `claude` directly. The guard gives Claude Code a terminal of its own and passes everything through. When it sees `\x1b[H` followed by at least half a screen of `\x1b[2K\x1b[1B`, it holds the output until Claude Code pauses (30 ms, at most 300 ms). It then reads the screen with `capture-pane`, finds the row where the repaint's first row is (`lost_rows`), and moves the rows above it into history with newlines on the bottom row before passing the repaint on. A fresh screen (`/compact`, `/clear`, ctrl+o) matches nothing, so all its rows move up, including the old prompt box. If the screen can't be read, the repaint passes unchanged.
  - Behind the guard on a private socket, `/compact` after the same answer left every line once. The fake agent in `test_screen_guard.py` repaints like an idle compaction: without the guard it loses 4 rows, with it none. A real idle compaction is untested so far. It needs ≥100k tokens of context and fires 54 minutes after the last turn (0.9 of the 1-hour cache).
  - tmux names the pane after the guard (`agentboard-guard`); `tmux.display_info` reports it as `claude`. The name has no "claude" in it, so the process-tree lookups (`conversations`, `task_titles`) pass over it to the real Claude Code. Its relaunch after an update is `execve` in the same process, so the guard stays attached. Only sessions spawned after this change have the guard.
- **Repairs for history a resize already damaged.** Three repairs run on the desktop's history (`fitHistoryTables`) and on the phone and narrow panes (`reflowFrame`):
  - A box-drawn table that no longer fits is joined back from the rows tmux marked soft-wrapped, and drawn again to fit. Pipe tables are left alone in the grid, since there they are usually source text.
  - The row just above the redraw keeps its wrap mark, so the first redrawn table row hangs off the old copy (even on one row, once a wider reflow joins them). `splitRedrawSeam` cuts it off where a row with the next row's column widths starts.
  - After widening, Claude Code writes its first redrawn rows broken where the old width ended: the second piece is indented and has no wrap mark. `brokenTableRows` joins such a pair only when the result has the column widths of a neighbouring row.
  - `tmux._with_soft_wraps` must accept two things a reflow leaves behind: a wide glyph pushed off the last column with no padding cell, and an empty continuation row that `-J` folds away. Either one used to drop every wrap in the frame.
- **Re-wrapping must stay cheap; it runs on every snapshot.** A 2000-row history took ~150–220 ms to re-wrap, mostly re-reading the same colour codes and measuring characters one at a time. SGR sequences are now parsed once each, rows that fit skip character splitting, and `wrapText` keeps 5000 wrapped rows. The next snapshot repeats nearly every row, so it now takes ~70 ms, with output byte-identical on the captures.
- **Claim from recent input, never from `document.hasFocus()` or heartbeats.** A browser left open on another PC is still visible and can still report focus. With either signal, two machines fought over the width every 5 s. A claim now sets only the width new sessions start at.
- **Batch liveness checks — one `list-sessions`, not N `has-session`.** `_poll_background` forked `tmux has-session` per session every 2 s (17 sessions = 17 forks/cycle). `list_sessions()` returns all live names in one call; empty set == server down == all dead. (The per-session `display_info`+tail capture for state detection still forks 2×/session/cycle — that's the dominant background cost, a later optimization.)

### Conversation view (대화) and the terminal's bottom
- **An agent's text comes from its transcript; the terminal can't give paragraphs back.** Claude Code breaks its answer into rows at the session's width and ends each row with a newline. In 12 live sessions on 2026-12-05, tmux marked 0–1 of ~3000 rows as soft-wrapped. A phone or a narrow pane wraps those rows again and can't tell a paragraph's end from a width break, which is where "여기저기서 깨진다" came from. Every re-wrap repair stays a guess. The transcript keeps the original markdown, so agent sessions open on 대화 and each device lays it out at its own width (tables and code scroll inside their own block). The terminal is one click away. A session whose transcript isn't found falls back to it on its own.
- **터미널 lasts while its session is in view; never remember it.** The choice used to be kept per device (`agentboard.output.view`), so one click on 터미널 opened every agent session on that device on the terminal from then on. On 2026-12-06 that looked like the update had been undone ("왜 예전버전으로 돌아갔어"). Another session or tab now opens on 대화 again. The terminal stays for what 대화 can't show: plain shells, sessions whose transcript isn't found, other PCs' sessions and full-screen programs.
- **Find the transcript through Claude Code's per-process registry, never the newest file.** Claude closes its log between writes, so searching open descriptors matched 4 of 31 live agent sessions. `task_titles.exact_source` matched 27 in ~3 ms: it reads `~/.claude/sessions/<pid>.json` and accepts it only when the process start time matches. The 4 it missed had two agents in one pane or no registry; they fall back to choosing by hand.
- **Of two agents under one shell, the pane shows the terminal's foreground job.** An agent suspended with Ctrl+Z and another started in the same shell made the pane "two agents, no unique owner", so it fell back to a conversation chosen by hand. That choice names one transcript and never follows `/clear`. On 2026-12-10 term-350's running agy cleared to a new conversation, and its 대화 kept showing the one picked on Dec 6 ("컨텍스트 클리어하고 나서 대화창에 내용이 안 붙는다"). Three live panes had this shape: one stopped agent (state `T`) and one running. `task_titles.foreground` keeps the agents whose process, or an ancestor below the shell (a `screen_guard` relay), is in the pane's foreground process group (the shell's `tpgid`). With one left, the lookup is exact again and wins over the hand-picked choice.
- **Bind `agy` by its presence lock, never by an open conversation file.** Antigravity keeps each conversation in `~/.gemini/antigravity-cli/conversations/<id>.db` (SQLite, one protobuf step per row; `antigravity.py` reads the fields matched on CLI 1.5.23). After `/clear` it still holds the old file open, but it moves its `presence/<id>.lock` to the new conversation, so the lock names the one on screen. It bound 3 of 4 live `agy` sessions on 2026-12-05; the fourth held no lock. A tool step is written again when it finishes and an answer while it streams (status 2 and 8; 3, 6, 7 are final), so `end` is the first step that may still change. A failed command is still a finished step: its result says `Command exited with code N`.
- **Read a transcript from where the last read ended.** The first 대화 view repeated three things on every 3 s poll: it scanned every transcript of every project (158 files, 3.6 GB), read the process table twice, and parsed the last 4 MB. That was ~0.3 s of CPU and 31–114 KB per viewer. A page now returns its `end`, and `?after=<end>` reads only the records appended since: 0.1 ms and ~100 bytes when nothing is new. A first page takes ~35 ms and ~40 KB.
- **Conversation text is ~1.5% of a transcript.** Tool results are 65% and reasoning 12%. A page carries messages and one-line tool runs (name, what it acted on, ✓/✕). A run's input and output are read only when it is opened (`/tool`). Reasoning is never shown.
- **What exists only on the terminal stays live under the conversation.** That is the status line, the input box, and any question the agent asks (permission prompts, choice lists, the folder-trust question). `terminalTail` starts the strip at Claude's input-box rule, at a question's rule, or at Codex's prompt, with the status line above it. It re-wraps the strip like the phone does. Numbered choices become buttons that send their digit. Antigravity puts its elapsed time and current activity on its status line (a braille spinner) and often a `└ …` line under it; Claude Code sometimes adds `⎿ Tip: …`. Lines hanging under a status line belong to it, or the strip drops the status line and only the input box is left ("agy는 경과시간과 작업내용이 밑에서 안 나온다").
- **The conversation takes the keyboard as the terminal does.** Only the terminal had it: in 대화 a click and a key reached nothing, so a desktop could answer only through the input card's Ctrl+Enter ("대화창에서도 키보드 누를 수 있게… 전송이 안된다", 2026-12-07). A click in the conversation or its strip (not a drag that selected text, not a control) focuses a hidden field in `TerminalTail`, and keys go as `terminal-input` with the bytes xterm sends (`keyInput`); page keys scroll the conversation. Ctrl+C copies and Ctrl+V pastes there too, as in the terminal. Text goes once the IME commits it (`typing`): the field never empties mid-composition, since that breaks the next Korean syllable, and an Enter that commits a syllable is sent after it. Phones keep the input card.
- **Hold the conversation at its bottom until the reader scrolls up.** It was scrolled down once, when a page arrived. The strip appearing under it, code colours and diagrams drawn later then changed the heights, and a tab switch left the last lines out of view ("탭 전환 시 맨 밑을 볼 수 있게"). A ResizeObserver puts a view that was at the bottom back there; scrolling up lets go, and ↓ 맨아래 (shown whenever the view isn't at the bottom) takes hold again.
- **Lay the conversation out like a document, not a centred chat.** In a wide pane its centred 820px column floated apart from the left-aligned toolbar, strip and input ("중앙정렬되어 있어서 어색", 2026-12-06). It now starts at the left. Text stops at `--measure` (50 × `--fs-content`, about 50 Hangul a line), and tables and code may run past it to the pane's width. The global reset had also left paragraphs and list items with no space between them. Code blocks get a border, since their fill is 1.07:1 against the page. Tool runs outnumber messages about 4 to 1 (147 to 40 on one page), so they are muted, and colour marks only a run still going or one that failed. The provider line under the conversation shows only for a conversation chosen by hand.
- **The strip needs screens, not history.** The page sends `screen-only`, and the server cuts each snapshot it sends that page to the screen rows: 220–330 KB becomes ~5 KB. The server forgets this on a reconnect, so `ws.ts` sends it again before `active`.

### Tabs across devices
- **Open tabs are shared; the tab in view is not.** A device's file and web tabs, their order and the workspace list used to live in that browser's localStorage, so the desktop app, Chrome and a phone each showed different tabs. They now live in `.session-view.json` (`tabs`, `workspaces`), and every device follows changes made on another. Picking a tab is stored with the device's id, but nobody follows it live, because two screens in view would pull each other along. A device that comes back continues on the last pick made elsewhere while it was away (`continueElsewhere`): a page shown again after being hidden, or opened fresh. Diffs and captured logs stay on the device that made them.
- **The shared list starts as the union of every device's tabs.** Seeding used to be first-come: the first device to open a workspace after the change set its tabs, and file tabs open only on another device were closed there. Now each device, the first time it sees the shared list, adds every tab it kept in its own storage (`shareKeptTabs`, all workspaces at once, before the lists are applied) and the server appends those it doesn't have yet (same id or same file). The device marks this done (`agentboard.tabs.merged`) only when every workspace's tabs were accepted, so a failed start tries again.
- **A tab another device opened arrives without its text.** It shows at once as `pending` and reads the file in parallel with the others. Restoring used to read every file one after another behind "작업 화면 복원 중…". A file that can't be read stays as a tab that says so (`missing`), so the shared list doesn't keep re-adding it.
- **Never let a shared list close a tab being edited here.** The tab stays and is shared again, once per list that left it out, so a refused write can't loop.
- **A list older than this device's own change must not undo it.** Changes are sent one at a time, and each request times out after 15 s so a dropped phone link can't hold the rest. While a workspace's change is unanswered, lists arriving for it are ignored; the answer reconciles it. `session-sync` sends the view only when its revision changed, since it now carries every workspace's tabs.

### File editing (DocSurface, previews, notebooks)
- **Don't write the iframe's DOM back to the file.** Page scripts rewrite their own DOM (slide classes, wrappers, rendered math), so `outerHTML` would bake that into the source. Each start tag gets a `data-ab-i` ordinal (parse5 source offsets — same tree construction as the browser); an edit replaces only that element's inner source range, when the normalized source still equals the DOM's `before`.
- **When scripts changed an element's markup, edit its text, not its HTML.** Once a preview loads its project's files (`site_libs`, reveal.js, anchor.js), Quarto pages append anchor links to headings, put classes on children and render math, so an element's HTML almost never equals its source and the equality check above refused nearly every edit ("스크립트가 수정하고 있으니 소스로 바꾸라니"). The runtime also sends the element's text (`<br>` as `\0`), and `editText` writes the change into the source's own text pieces (an entity or CRLF is one piece; tags and attributes stay as they are). Where scripts changed the text too, the change is found by the text around it, and only if that text occurs once. This needs a preview of the current source, since a stale one could name another element. Text a script filled in is refused, and a typed line break adds a `<br>`, so that edit reloads the preview. Checked on 234 one-character edits in 5 Quarto pages (notes, slides, chapters, labs): every one changed exactly that character in the source.
- **Write a preview edit as a text change even where the page's markup is the source's.** Chrome puts a word typed over the text after a `<b>` into the `<b>`. On 2026-11-13 a section name typed over "문제" in the LAB021 deck's `<b>1</b>문제` was saved as `<b>1선속기반 … 이유</b>`, inside the number circle. Plain-text editing changes nothing but text, so `applyPreviewOp` writes every commit through `editText` when the element's text in the page equals the source's. It then sends the page the element as the source now has it, so the page also shows the text outside the `<b>`. The page's markup is written only when the source's text pieces can't be read.
- **A preview iframe swallows a dragged tab.** Drag events over an iframe go to its page, so a pane showing an HTML preview never showed "여기에 화면 분할" and couldn't be split by dropping a tab on it. While a tab is dragged (`body.dragging-viewer-tab`), iframes in panes get `pointer-events:none`.
- **A clicked tab keeps the keyboard, and the tab bar uses ← → Home End.** A slide deck opened from its tab switched tabs on → instead of slides; it only worked after a click into the slide. `HtmlPreview.takeKeys` focuses the iframe when it loads or its tab is clicked again while the pane's selected tab holds a mouse focus (not `:focus-visible`), and after a reload of a page that had the keys. A tab reached with the keyboard keeps them, so the tab bar can still be walked.
- **Parse the file behind the same head the iframe sees.** `htmlSource` parses `SHAPE + file` so `<html>`/`<head>` merge and the insertion mode match the preview; parsing the file alone gives ordinals for elements that don't exist in the iframe.
- **Don't reload the preview for preview edits.** A reload re-runs the deck's scripts and drops the reader back to slide 1. The parent answers each edit with patches (inner/after/remove + ordinal shift); it reloads only when the rest of the file would parse differently or the iframe is stale. Disk/source changes do reload, with scroll + hash restored.
- **A previewed HTML page loads its project's files through a signed address, not the cookie.** The iframe's opaque origin gets no session cookie, so `/api/preview-base` (cookie-checked) issues `/api/preview/<token>/` for the page's project (nearest folder with `.git`/`_quarto.yml`, so `../site_libs` resolves), read-only, a day long, dot-files refused, every response `CSP: sandbox` so an HTML file opened from it can't act as the app. The page gets a `<base>` for its folder; its CSP allows that prefix and the common CDNs and nothing else, so what it reads can't be sent anywhere. With a `<base>`, `#s2` would load the folder: the runtime moves same-page fragments itself and hands other links to the parent (a project page opens in a tab, anything else in a new window).
- **The injected runtime is `previewRuntime.toString()` — keep it self-contained.** No imports or module-scope references, and nothing that reads `</script`. It captures `parent.postMessage` and removes its own `<script>` before page scripts run; messages carry a per-load token, so page `postMessage` traffic (reveal.js events) is ignored.
- **A srcdoc page can't change its URL — the runtime absorbs `history.pushState`/`replaceState`.** The iframe document is `about:srcdoc` but resolves URLs against the app's, so a deck's `replaceState(null, '', '#3')` throws a SecurityError. Decks that call it during startup (the STML slides) stopped there, before scaling their slides to the window. The runtime wraps both, swallows the error and keeps the fragment so a reload returns to the same slide.
- **Edit mode claims a click only for text it would edit.** Swallowing every click (to keep click-to-advance decks still) also ate the deck's own ‹ › buttons, and a button's arrow text opened as an editor instead. Controls (`button`, form fields, `summary`, ARIA roles, links laid out as blocks) and symbol-only text (`→`, `▶`) stay the page's; inline links in a sentence are still edited as text.
- **Use `contenteditable="plaintext-only"` and swallow page events while editing.** Rich mode inserts style spans/`<div>`s; deck keyboard handlers would turn arrow keys and Space into slide changes. Enter checks `isComposing` (Korean IME).
- **One surface, one save policy — don't give a format its own.** HTML, Markdown and code tabs each had their own toolbar, save rule (autosave vs Ctrl+S vs 💾) and disk handling; users couldn't predict any of it. `DocSurface` owns modes, undo, save state and the banner; `docSync` owns saving and disk follow. A new format adds a rendered view that edits through `DocEdit.apply` (an undo step + an immediate save) and registers `setPaused` while an inline editor is open.
- **원문 means the same everywhere: the part being edited, in its source.** Markdown opens the block's markdown in place; an HTML file is its own source, so 원문 switches to 나란히 and selects the element's range (`DocEdit.showSource`, parse5 offsets, `CodeEditor.reveal`); a notebook cell opens its markdown, and the notebook's 소스 shows every markdown cell's.
- **Editing is a mode, not a switch on top of the preview.** With 미리보기 plus a ✎ switch, a click on rendered text sometimes edited and sometimes didn't, and a notebook cell opened its source on a click either way ("렌더상태에서 고쳐지지 않아… 모드를 구분하던지 해"). Now 보기 never edits on a click (no 원문, checkboxes inert), 편집 edits where it is rendered, 나란히 adds the source, 원본 is the source (it was 소스); notebooks get 보기 / 편집 / 원본. `useDocMode` remembers each kind's mode (`agentboard.doc.view.<kind>`) and starts someone who had ✎ on in 편집.
- **Every save goes through `store.saveTab`.** It chains writes per tab, so autosave, Ctrl+S and closing a tab never send two writes with the same `expectedVersion` (the second would 409 against the first). A closing dirty tab saves instead of asking.
- **When the tab and an agent both changed a file, merge; ask only when they changed the same lines.** On 2026-11-13 an agent shortened a table-of-contents line in a deck at 06:17:16. The reader was then editing a section name in the preview, and an open editor holds disk loads. The save was refused, the banner asked for one whole version, and the reader's save at 06:18:21 put the old TOC line back. Now `docSync.rebase` merges by lines (`merge3`) whenever the poll finds an agent's write under unsaved changes or a save is refused. The base is the tab's `disk` (the file's content at the tab's `version`). Autosave then writes the result, and the undo steps are dropped because they predate the agent's write.
- **A conflict stops autosave until the reader picks a version.** It is a conflict only when both sides changed the same lines, when one side inserted next to the other's change, or when a diff needs more than 2000 edits to compare. Retrying would 409 every second, and saving without the version check would erase the agent's write. The banner offers the disk version or "이 탭 내용으로 저장", which replaces the whole file.
- **Poll `/api/file-stat`, not `/api/file`.** Every open file checks once a second; re-reading the whole file each time is a lot of traffic on mobile. PDFs/images reload only once the signature holds still for a tick — a PDF being written is otherwise loaded half-finished.
- **A document's 새로고침 reads the file from disk first (`DocEdit.reread`).** It used to re-run the page from the tab's copy, so it showed the old file whenever the poll hadn't ticked yet or was held by an open editor ("새로고침하면 바로 반영되어야"). Poll requests time out after 10 s (`quietJson`); one that never answered left the poll `busy` for good. Markdown/Quarto documents lost their ↻ when files began following the disk (the tab bar hides it for them), and were asked for back ("마크다운 문서들 새로고침 버튼 살려내", 2026-12-09). Their toolbar's 새로고침 does the same read, then reads the Quarto includes and saved outputs again and gives each picture (`/api/file-raw`) a new address (`_r`), since a figure an agent redrew keeps its file name.
- **A PDF the page kept must be checked against the disk when it is shown again.** The viewer keeps parsed documents across tab switches (`pdfCache`), and the change poll ran only while the PDF tab was in front, starting from whatever the file was then. A paper recompiled while 대화 or another tab was in front came back as the old pages ("pdf뷰어도 캐시를 안 풀어서 컴파일된 거를 바로바로 확인 못 한다", 2026-12-11). The browser's cache was never the cause: the gateway sends `no-store`. `/api/file-raw` now names the version it sent (`X-File-Signature`, read from the open file), the cache keeps it, and `useFileChanges(path, shown)` compares the disk with the version on screen, so a change made while away reloads about a second after the tab is shown. `PdfViewer` follows its own file, so the phone's explorer preview does too.
- **A LaTeX document's source is prose, not code.** A paper is read and written in its source. A `.tex` tab had the code editor's look: 13px D2Coding across the pane's full width (paper A: 154 of 1061 lines over 160 characters, one of 2114), in One Dark, where commands were brighter than the text ("tex파일 에디터가 가독성도 떨어지고 글이 잘 보이지가 않아 편집할 맛이 안 난다", 2026-12-11). A `.tex` source (`CodeEditor prose`) now uses Pretendard at 15px (its own size, `agentboard.cmFont.prose`, Ctrl +/−) in a 50em column, with the text in the page's text colour, commands muted, braces dim, math one soft colour, and `\section` lines as headings. CodeMirror listens on the column only, so a click beside it places the caret on that line. `.sty`/`.cls`/`.bib` stay code. Asked next for a more readable face ("글씨체도 가독성 더 좋게"), which only the reader can judge, the toolbar's 글꼴 switches it on the paper itself (`agentboard.tex.font`): 기본 (Pretendard), 명조 (Literata, made for long reading on screens), 논문 명조 (Source Serif 4, close to the printed paper), 또렷한 고딕 (Atkinson Hyperlegible Next, which tells 1/l/I and 0/O apart). Each is Latin only (Hangul stays Pretendard), in a versioned `fonts/` folder, and fetched only when picked; the serifs keep their optical-size axis. A new face changes every line's height, and CodeMirror measures only when it starts, so the editor measures again once the face has loaded.
- **A LaTeX file travels with its PDF, and a click on either shows the other through SyncTeX, never through a guess.** "tex와 pdf를 손쉽게 왔다갔다… pdf에서 섹션을 누르면 tex창으로 가서 열리도록" (2026-12-11). A `.tex` tab opens on 나란히: the source beside the PDF made from its document (원본 / 나란히 / PDF). That PDF is the one beside the main file, named after it; a section file finds its main file through `% !TEX root`, or a main file beside it or one folder up that `\input`s it. A click on the PDF marks its line in the source (opening the file it came from), a click in the source or an outline entry scrolls the PDF there and marks that spot, and in PDF alone a click opens 나란히 at the line. Both marks stay, in the same colour, until the next link (a recompiled PDF drops its mark, since things moved): what was asked for is "tex를 클릭하면 해당 pdf 부분이 하이라이팅, pdf를 클릭하면 반대로", and a mark that faded in 1.8 s or a plain selection didn't read as that. SyncTeX gives a box per printed line (5–8 for a paragraph-long source line); drawn one by one, with outlines and heights that overlapped, they looked like messy stripes ("pdf 하이라이팅이 너무 지저분"). Stacked lines of one column are merged into one block, drawn as a soft fill with a bar at its left, like the source's mark. Left of the source, 목차 lists what the source's own commands mark (sections at their depth, abstract, appendix, references, `\input` files, and with 그림·표 the floats by caption), leaving out what TeX doesn't read; all 438 entries of 14 real files point at their command's line. The map is TeX's own, written at compile time. The agents compiled without it (3 papers had one), so `tools/synctex/install.sh` puts a wrapper for pdflatex, xelatex, lualatex and latex in `/usr/local/bin`, which every session searches before `/usr/bin` (42 of 42 on 2026-12-11), and latexmk calls them by name. It adds `-synctex=1` unless a compile sets it or builds a format (machine config, outside the repo's runtime). Not every PDF can have a map: a compile by absolute path, on another PC or in a service of its own (Aldine) has none. So the server answers only when the map comes from the compile that wrote the PDF (written within 10 s of it); otherwise nothing moves and the pane says why. **Follow the compiled lines into the edited source; don't refuse every edit.** At first any save after a compile stopped all linking ("위치 연동 안되는데?", 2026-12-11): paper A_R1's PDF and map were written at 03:14:00, its source at 03:14:06, so every click was refused as edited. Editing between compiles is the normal flow. The wrapper now copies the project's `.tex` files the map names as the compile ends (`~/.cache/agentboard/synctex/<sha1 of the map's path>/`, `.map` and `.cwd` saying whose; copies not compiled for 60 days go). The map's lines are that copy's, and a line diff (`difflib`) carries them to the source as it is: an unchanged line exactly, a reworded line of the same size to itself (flagged), and a line written since gets no answer (`new`: not in the PDF yet). Without a copy (a PDF from before, or a compile the wrapper didn't see) a source edited since is refused as before. On a copy of paper A compiled as usual, 100 random body lines went to the PDF and back: 99 to the same line, 1 within 2 (SyncTeX's own). With 3 lines then written at the top, all 100 still went to the same PDF spot, and PDF → source gave each answer moved by exactly 3. Before that, a click was matched to the source by runs of letters. It was removed as not robust ("로버스트하지 않으면 적용하면 안된다"): against SyncTeX, a run found once was right 97% of the time and one placed by its neighbours 50%. A wrong jump is worse than none.
- **A rendered document's line numbers come from its blocks and sit where the blocks are laid out.** "md파일에 줄번호 나오게" (2026-12-10): 소스 had them (CodeMirror), the rendered view didn't. Each `data-mb` block's start offset gives its line (`MdRender.lines`), and `placeLines` puts it in a margin beside the block's first line of text, measured on screen: pictures, diagrams, zoom and width move blocks, so a number computed from the source alone would drift. The margin sits outside the zoom, so the numbers stay readable at 50%. Blocks laid side by side (columns) show the first. CRLF files have no blocks to edit, but are mapped on the text marked reads (the same lines) just to number them. 줄번호 hides the margin (`agentboard.md.lines`); the wrapper stays, since moving the page element would rebuild it and lose the code colours and any open editor.
- **Esc keeps the text in every inline editor; only 취소 drops it.** Autosave makes Esc-as-cancel the one way to lose typing; ↶ undoes a committed edit instead.
- **Notebook autosave must not be an operation.** The `save` action shown as an operation disables the cells (read-only) for its round trip, eating keystrokes. `autosaveNotebook` runs it quietly in the queue, skips running cells (their outputs save once the run ends) and a changed file. A disk change auto-loads only with no unsaved work and no kernel — `reload` restarts the kernel.
- **A notebook markdown cell is a `MarkdownPreview` with a `DocEdit` of its own — don't give cells another editor.** `NotebookView.cellDoc` finds the cell by `id` (index for old notebooks without ids), writes through `editNotebook` and autosaves at once; ↶ is per cell and refuses when the source no longer equals what the edit wrote (an agent changed it since). An open editor holds the notebook's disk reload. Cells are read-only during a run or operation: an edit arriving then would conflict with the outputs, so an editor left open as a run starts copies its text to the clipboard instead. 원문 (and an empty cell) opens the whole cell's markdown. Checked on 3.8k markdown cells of real notebooks: 97.7% of paragraphs, headings and items edit rendered.
- **Markdown blocks map to source ranges; a container whose lines don't map stays read-only rather than guessing.** Each block element carries `data-mb`; `markdownBlocks` maps it to a source range (marked's token `raw`s tile the source; list items and quotes lex their children from prefix-stripped text, mapped back line by line).
- **Never write rendered text back as markdown — it has lost the `**`, `$…$` and `[@key]` it came from.** Editing a paragraph, heading or item where it is rendered goes through `markdownInline`: the block's inline markdown is lexed again into text pieces (written back through a character map, so an entity, escape or smart dash next to the edit survives), formatting wraps (their markers stay around what is left inside) and atoms (math, citations, images: kept or deleted whole). The pieces are rendered by the document's own renderer and must reproduce the text on screen; anything else (inline HTML, a mismatch) opens the block's markdown instead. Checked on 38k blocks of real `.md`/`.qmd` files: 97.6% edit rendered, the rest (mostly inline HTML) open as markdown; `inlineModel` refuses any block that would not read back byte-identical untouched.
- **Write nested lines back with the source's own prefixes (`MdBlock.prefixes`), not a recomputed indent.** `>>` quotes, lazy continuation lines and whitespace-only lines in code would otherwise change on every save. Checked against 33k blocks in real `.md`/`.qmd` files: an unchanged block writes back byte-identical.
- **Don't re-render the document under an open block editor.** The editor is mounted next to (or inside) the rendered element, so `MarkdownPreview` freezes what it shows and registers `DocEdit.setPaused`, which holds disk loads (and undo) until the editor closes.
- **A Quarto preview pairs saved outputs with cells by number, not order.** `useQuartoSources` reads the last run (`_freeze/<path>/execute-results/html.json`, via `/api/quarto-freeze`) and includes (nested, read-only, opened with their label's link), and follows both on disk. The run numbers every cell (`execution_count`, `eval: false` ones too) but leaves out a cell that shows nothing (code hidden, no output) or has `include: false`; pairing in order shifted every output after such a setup cell. A cell whose code differs from the run's is labelled as an older result. Checked on the deep-learning course: 361 outputs over 27 documents, all paired, every figure found.
- **Code colours and Mermaid diagrams are added after the document renders (`markdownEnhance`) and change no text or block.** A diagram is an `<img>` of the SVG (it can't run script or reach the page), inside the block's `<pre>`, so a click still opens its source; a diagram that doesn't parse keeps its source with a note. `mermaid` loads only when a document has one.
- **Quarto is rendered approximately, in the browser.** marked plus extensions for front matter, fenced divs (callouts, columns, conditional content), cells, spans, citations and smart dashes. Cells aren't executed and OJS doesn't run; Quarto's own render is the reference. Running `quarto render` per edit would take seconds and gives no source map. CRLF files render read-only (marked rewrites line endings).

### File transfer
- **Upload in pieces, never as one body.** Uploads were refused over 100 MiB, a number with no reason behind it ("왜 대체 100메가로 막아놓은거지", 2026-12-10). Each was also one request owned by the file panel, and the panel is keyed by workspace, so switching workspace aborted it. Now `transfers.ts` holds every upload in one queue owned by the page. Each file goes in 16 MiB pieces, appended to `.upload-<id>.part` beside its target. A dropped connection or a server restart (a deploy) costs one piece: the upload waits (up to 30 s between tries, about 15 minutes in all) and continues from where the server's part ends (409 `{offset}`). No piece is larger than 16 MiB, so the gateway's body limit never applies. The only limit is the disk: an upload leaves 512 MiB free. Only leaving the page stops an upload, and the page asks first (`beforeunload`, `reloadApp`). A part nobody continued for a day is removed when the next upload into that folder starts.
- **Ask before a name that exists, and never replace one unasked.** The first piece answers `exists`, and the card offers 덮어쓰기, 둘 다 두기 (`name (2).ext`) and 건너뛰기. A finished part is linked to its name (`os.link`), so a file that appeared meanwhile becomes `name (2)` rather than being replaced.
- **Files go up from the file explorer only.** The chat input also took drops: it uploaded the files and typed their paths, which read as sending them to the agent ("채팅창에 드래그 드롭하는거는 헷갈리니까 빼는게 나은거 같은데"). Uploads now start only from the explorer: its ⬆, a folder row's ⬆, or a drop on the tree. A drop goes to the folder under the pointer (a file's row means its folder), and that folder is highlighted and named. A file dropped anywhere else is refused, since the browser would open it in place of the app, and a hint says where files go. Folders can't be uploaded (the drop says so). The in-app browser's file chooser (25 MB) is separate: it hands files to a web page, not the workspace.
- **One way to download each kind of thing.** A file on disk downloads through `/api/file-raw?download=1`. That is an attachment under the file's own name (phones ignore `<a download>`), with its size and Range support, so the browser shows progress and can resume. The explorer row's ⬇ uses it, and so does the tab bar's ↓ for a file tab, which saves the tab first if it has unsaved edits. A notebook downloads as the page holds it, outputs included. A diff or log downloads as shown. The notebook toolbar's own 다운로드 repeated the tab bar's ↓ and was removed. Its conflict banner keeps "이 탭 내용 다운로드".

### PDF memos
- **Keep PDF memos beside the file, never in it.** The PDFs here are mostly compiled (LaTeX, Quarto); the next compile overwrites the file and any annotation written into it. Memos go to `/api/notes` (one JSON per path, written atomically: it is rewritten half a second after every pause in typing), and the PDF on disk is never touched.
- **A passage is found by its words; its boxes are only a cache.** A memo stores the quote, 40 characters on either side and its offset in the page's text. Each time a page's text layer appears, its passages are measured again, and a recompiled PDF moves them. Spaces and line breaks don't count. A passage stays on its own page only if the words around it are there too; otherwise the best match over all pages wins, and only a distinctive one. If the words before and after it now sit together on its page, it was deleted or rewritten there: 찾지 못함, probably fixed. Checked on 9 real PDFs (papers, Korean notices, a 422-page engine manual), 150 random passages each. Found in place: 100%. Found after words were added above it: 100%. Found after every page shifted by one: ~94%. Reported missing when deleted: ~96%. The misses are text that repeats (running headers, references, part lists).
- **The page's text is its text items joined with nothing.** That is exactly the text nodes of pdf.js's `TextLayer` (verified on 72 real pages). A line end is a `<br>` with no text, so offsets come from text nodes only. `readText` puts a space there for the quote people read and the request sent to chat. Measure a range text node by text node: a range's own boxes include the elements it spans, such as the selection helper below, which can cover the whole page.
- **Port pdf.js's selection helper with the text layer.** Without its `endOfContent` block, moved after the selection's moving end, a drag across the gap between lines selects to the end of the page. TextLayer also appends a measuring canvas to `body`; `.hiddenCanvasElement` must stay hidden.
- **Scanned PDFs have no text — that is what ▭ is for.** An area memo is a box on the page; it can't follow a recompile and isn't re-anchored.

### Voice input
- **Speech is written out on this server, never by a browser service.** Web Speech API sends audio to Google/Microsoft and doesn't work in Electron; the lab keeps such data on-premises (MeetingRecorder exists for that reason). The browser records (MediaRecorder, Opus) and `/api/transcribe` hands the file to a local Whisper worker.
- **Run the worker with `-I` in its own Python.** faster-whisper lives in a conda env, not the backend venv; started as a script from `backend/`, the folder's `config.py`/`models.py` would shadow its imports. It speaks JSON lines; library prints are moved to stderr so they can't corrupt the protocol.
- **Keep one worker loaded, stop it when idle.** Loading large-v3-turbo takes ~8 s, a short clip then ~0.3 s; recording start calls `/api/transcribe/warm`, so the load happens while the user speaks. After 10 idle minutes the process exits and the shared GPU gets its ~1.6 GB back; it picks the GPU with the most free memory (CPU int8 if CUDA fails). A dead or stuck worker is replaced on the next request.
- **The microphone needs a secure page.** `getUserMedia` is undefined over plain-HTTP LAN; the button explains instead of failing silently. The desktop app grants audio capture to its own page's origin only — web tabs (other sessions) keep every permission denied.
- **Phones have no 🎤 button.** Their keyboards already dictate into the input card.

### Mobile / UI
- **Style with the role tokens at the top of `index.css`; don't add a value.** Rules written over time used 27 font sizes and 136 colours. Purple and blue both meant "selected", and "working" was green in one place and purple in another. Next to Paseo the app read as small and busy (2026-12-02). The roles:
  - **Type:** one face, Pretendard (`--font-sans`), everywhere but code and terminals (D2Coding). Windows had mixed Segoe UI with Malgun Gothic, and every device drew Hangul differently. Buttons and fields inherit it; browsers otherwise give them the system's face. Six sizes, `--fs-xs` 12px to `--fs-xl` 22px. What is read and what is typed share `--fs-content` 15px (the conversation, documents, the input). Names (sessions in the list, tabs) use `--fs-base` 14px, and secondary rows and code use `--fs-sm` 13px. Raising only the reading size (16px) made the input smaller than the text it answers. A phone's text fields stay at 16px.
  - **Colour:** a dark grey page (`#1b1c20`) under off-white text (`#d5d7dd`), ~12:1. Near-white on near-black (16:1) glared and tired the eyes ("검은색에 하얀 글씨 눈이 피로", 2026-12-06). The terminal's background and default text in `TerminalManager`/`MobileTerminalView`, and the page's first paint in `index.html`, repeat these two values.
  - **Surfaces, text and lines:** `--bg-*`, `--text-*`, `--border*`.
  - **Selection:** `--selection*` for whatever is open or chosen.
  - **States:** `--st-*` for every session state.
  - **Accent:** `--accent` only for a surface's one primary action, links and keyboard focus.
  - **Buttons and borders:** buttons are filled, with no outline. Borders go on inputs, cards, menus and pane edges.
  - **File kinds:** `--kind-*`, one colour per family of files (`fileKinds.ts`), only in a kind's mark. Files all looked alike ("파일형태별로 정체성이 잘 구분되지 않는다", 2026-12-11): the explorer drew one grey icon for every file, and tabs marked only PDF, NB and MD, the rest `▤`. The same mark (TEX, PDF, MD, QMD, HTML, NB, PY, IMG …) now starts each explorer row, tab and document toolbar. A kind names its rendered view after what it shows (LaTeX: PDF, HTML: 페이지).
  - **Literal colours:** only in document content (code colours, callouts, diffs, PDF memos).
- **The session manager attaches; it doesn't list what to attach.** It had a separate 미연결 filter whose rows were connected one at a time, and it was always empty (0 of 39 live sessions on 2026-12-05), so its purpose was unclear ("실체가 모호하다"). Opening it, or 새로고침, now calls `/api/attach-all`, which attaches every tmux session on this computer the app doesn't show (one started outside the app, or a record marked ended whose session still runs) and says how many it attached. A live session can't be removed from the app, so nothing is attached against someone's choice; 숨김 is the way to keep one out of sight.
- **Don't auto-reload from the client.** Slow mobile + reload script = infinite loop. Cache-bust on the server side instead.
- **An open page keeps running the old build after a deploy.** Nothing inside it (a view's 새로고침) can show the new app. `appUpdate` compares the entry chunk the served `index.html` names with its own on WS reconnect (a deploy restarts the server) and on focus, then shows a notice with a 새로고침 button; the preview's 새로고침 reloads the app instead when it is outdated. Still user-initiated, never automatic.
- **Don't asymmetrically resize fonts on keyboard show/hide.** Viewport jitters; users lose their place.
- **Don't apply every `visualViewport` resize to `--vvh` (app height).** The keyboard slide fires a burst of resizes (per-frame app reflow = "화면이 보였다 안 보였다" flicker), and the Korean IME suggestion bar toggles ~50px on nearly every keystroke. `main.tsx` debounces to settle-once (120 ms) and ignores <100px wobbles while an input is focused (re-synced on `focusout`).
- **Don't forget to re-fit the terminal on session switch and font change.** Saved scrollTop must be restored after fit.
- **Don't shrink the mobile font to fit 80 cols — it goes to ~8px and is unreadable.** `CANONICAL_COLS` is fixed at 80 for cross-client consistency, so fitting 80 cols to a phone width forced a tiny font. Mobile now uses a FIXED readable font (`TARGET_FONT=14`; `refit` skips the width-shrink on mobile) and the 80-col grid overflows horizontally (`.xterm-wrap` `overflow-x:auto` + `touch-action:pan-x`). Bonus: a fixed font also stops the keyboard show/hide font jitter. Mobile `.input-textarea` is 16px (also stops iOS focus auto-zoom, which triggers under 16px).

### Concurrency
- **Don't `await` before reserving a session id in `spawn()`.** Two parallel spawns will collide. Reserve sync, fill async.
- **Don't reconnect the WebSocket on a tight loop.** Backoff exponentially with a cap.
- **Don't `write_text` JSON state in-place.** A SIGTERM between truncate and write leaves a half-written file; on next start `_load_titles` parsed an empty/garbage file, reset `_titles` to `{}`, and the next save committed the wipe to disk. Atomic write (`tmp + os.replace`) + don't auto-overwrite an unparseable file (rename to `.corrupt-<ts>` first) — see `sessions.py`.

### Security
- **Don't accept untyped JSON.** Pydantic + max-length on every model — we got bit by huge payloads.
- **Don't `dangerouslySetInnerHTML` raw markdown output.** Sanitize first.
- **Don't interpolate user values into shell commands** (looking at you, `pipe-pane`). Validate or escape.
- **Don't `os.path.join(root, user_path)` and call it done.** Resolve and re-check `is_relative_to(root)` to block `..`.
- **Don't authenticate only the WS handshake URL.** Verify the cookie on every upgrade.
- **Don't keep silent `except:` blocks.** Use the structured logger.
- **Don't serve static files without containing the resolved path.** `serve_spa` in `main.py` joins the URL onto `dist/`; without `resolve()` + `is_relative_to(dist)` a `/..%2f..%2fetc/passwd` reads arbitrary files **unauthenticated** (this route has no auth dep). Was a live CRITICAL bug — fixed. Mirror the file API's `_safe_path`.
- **Don't bind the backend to `0.0.0.0`.** nginx (same host) is the only ingress; loopback bind (`AGENTBOARD_HOST`, default `127.0.0.1`) keeps `:3002` off the network so nothing bypasses the proxy. Remote agents come in via nginx→`/agent-ws`, not direct.
- **Don't let the default password (`changeme`) boot a real server.** The token is a deterministic hash of it → auth bypass. `main.py` raises unless `AGENTBOARD_ALLOW_DEFAULT_PW=1`.
- **Check who started a state-changing request, not just the cookie.** Every `*.<tailnet>.ts.net` node is one *site*, so the `SameSite=Lax` cookie rides along from a course site or board page served there; with only a cookie check, a script on such a page could open `/ws` and type into a terminal, or POST `/api/upload`. `auth.OriginGuard` refuses unsafe methods and WebSockets whose `Sec-Fetch-Site` isn't `same-origin` (Origin vs forwarded host when the header is missing: the desktop relay). GETs stay open — another site can't read their responses.
- **Use `hmac.compare_digest` for every token/cookie compare** (`auth.py`, login, `agent_ws`). Plain `==` is timing-variable.

### Multi-machine (Hub + Agent)
- **Don't run streamer/tmux on the hub for a remote id.** The hub relays remote
  hosts; only the owning agent process touches that machine's tmux. The hub runs
  streamer/tmux *only* for `host="local"`.
- **Don't run an agent on the hub machine.** `host="local"` already covers it; a
  co-located agent would fight over the same tmux server and `/tmp` FIFOs.
- **Don't leak a bare id to the browser.** Every agent→browser frame must pass
  through `namespace.prefix_msg` (one call site in `agent_ws`), or a remote id
  collides with a local one.
- **Don't forget to demote the previous active host.** On session switch the hub
  sends `active:""` to the host that lost its last viewer, else it keeps polling
  at 80 ms forever (`ws._handle_active` / `_release_remote`).
- **Don't cap the agent WS frame size.** A 2000-line ANSI snapshot can exceed the
  `websockets` 1 MB default — the agent connects with `max_size=None`. Relay
  snapshots verbatim; never chunk them (shreds scrollback).
- **Don't bump session-id Pydantic limits back to 64.** Prefixed ids (`host:localId`)
  need `max_length=128` or remote commands 422.
- **Don't let agents talk plaintext.** `ws://` exposes the agent token (full remote
  shell). The agent refuses it unless `AGENT_INSECURE=1`.
- **Reject a re-registering host by evicting the stale conn, not with 4409.** A dropped
  TCP link lingers until uvicorn's ping timeout (~20-30 s); rejecting the reconnect
  blocks recovery that whole time. `agent_ws` closes the old ws and the old handler's
  `finally` no-ops via a conn-identity guard (`registry.get(host) is conn`).
- **Resume `active` on agent reconnect.** The agent starts with empty active state, so
  the hub replays `active` (with each viewer's `wsId`) for sessions in `_ws_remote` —
  else remote terminals silently drop to 2 s background polling after every blip.
- **Key remote `active` by the browser's `wsId`.** The agent tracks viewers per hub
  ws_id; without it, multiple browsers viewing one host collapse onto one poll slot.
- **Mirror remote titles + cap the mirror.** `AgentConn.titles` feeds late-joiner
  replay (`mirror_titles`); `MAX_SESSIONS_PER_HOST` bounds a rogue agent's memory use.
- **Never drop durable agent frames under backpressure.** The agent's send queue sheds
  oldest `screen` frames only; `spawned/removed/status/snapshot/...` must survive or the
  hub mirror desyncs (killed session stuck "running", lost scrollback).
- **Correlate remote spawns with `reqId`.** The browser can't use the REST reply's id
  (the agent assigns it); it matches the `spawned` event's echoed `reqId` — robust to
  concurrent spawns. Spawn failures surface via a `spawn-error` frame.

### Notifications (Web Push)
- **Hook pushes into `ws.broadcast`, not `streamer._detect_state`.** Broadcast is
  the one choke point both local *and* remote (agent-relayed) state changes pass
  through with correct prefixed ids. `push.maybe_push` inspects each frame.
- **Dedup per session or you spam.** `push._last_state` latches waiting/completed
  and resets on working/idle/running, so re-broadcasts don't re-notify.
- **The service worker must NOT cache app assets.** `sw.js` only renders push +
  handles clicks. Caching would serve stale JS — the app is cache-busted server-side.
- **iOS only delivers Web Push to an installed PWA.** Manifest + apple-touch-icon +
  "add to home screen" are required on iPhone; Android/desktop Chrome push in-tab.
- **`.vapid_private.pem` and `.push-subs.json` are secrets/state — gitignored.**
  The VAPID keypair is generated once on first run and must persist (regenerating
  invalidates every existing subscription).

### Out of scope (intentionally removed)
- **Server-side LaTeX rendering.** Heavy, error-prone, slow. Removed in `22238eb`. Use client-side KaTeX.
- **Playwright screenshot loops for visual verification.** User runs visual checks manually. Don't add automated UI screenshot tests — see feedback memory.

### Deployment
- **Don't `sleep` to wait for the server.** Poll `/api/health`. Failed health = exit non-zero from `deploy.sh`.
- **Don't run a plain `npm run build` to check a change.** `frontend/dist` is what the live server serves, and Vite empties it first — that ships unreleased JS and deletes the hashed chunks open tabs still lazy-load. Build to a scratch dir (`npm run build -- --outDir <tmp>`); only `deploy.sh` publishes (it stages, keeps old assets, swaps `index.html` last).
- **Don't keep nested `v2/`, `v3/` folders.** Repo is now AgentBoard-only at the root. The `/root/TermHub/` directory still exists on the dev box for the legacy `.env` location, but it's not part of this repo.
- **Don't commit `*.png` debug screenshots, `server.log`, `.session-titles.json`, `node_modules/`, or `yarn.lock`.** All gitignored — keep them so.

## Environment

- `.env` load order (first-found wins, see `backend/config.py`): `<repo>/.env` (documented location) → `/workspace/.env` (legacy nested) → `/root/TermHub/.env` (legacy dev box — this box uses it). Keys: `DASHBOARD_PASSWORD`, `AGENTBOARD_PORT` (or legacy `V3_PORT`)
  - `AGENTBOARD_STATE_DIR` — where mutable state lives (`.session-titles.json`, `.push-subs.json`, `.vapid_private.pem`, `.spawn-profiles.json`); defaults to the repo root, containers point it at a volume. `AGENTBOARD_DEFAULT_CMD` — overrides `config.json`'s `defaultCommand` (Docker sets `bash`; `claude` isn't in the image).
  - Docker: `Dockerfile` (multi-stage: node build → python3.12-slim + tmux) + `docker-compose.yml` (binds `0.0.0.0` inside, port mapping is the boundary; `/workspace` mount; `agentboard-state` volume). CI (`.github/workflows/ci.yml`) builds the image and boot-smoke-tests both bare and containerized servers on every push.
  - Multi-machine / security knobs: `AGENT_TOKEN` (remote-agent secret; defaults to `AUTH_TOKEN`), `AGENTBOARD_HOST` (bind addr, default `127.0.0.1`), `AGENTBOARD_COOKIE_SECURE=1` (HTTPS-only cookie), `AGENTBOARD_ALLOW_DEFAULT_PW=1` (allow the `changeme` default — dev only; the server otherwise refuses to start)
  - Terminal knobs: `AGENTBOARD_NO_ALT_SCREEN` (default `1`) — sets tmux `alternate-screen off` globally (on spawn + recover), so full-screen apps (Claude Code, vim, less) render into the normal buffer and xterm gets real scrollback; set to `0` to restore native alt-screen behavior. Panes already inside an alt-screen are auto-unstuck by the streamer at their app's next exit (window-local override — see Pitfalls). `AGENTBOARD_HISTORY_LIMIT` (default `50000`) — tmux scrollback depth for new panes (tmux's own default 2000 fills in minutes). `AGENTBOARD_SNAPSHOT_MIN_INTERVAL` (default `0.5`) — min seconds between history-growth re-snapshots.
  - Voice input: `AGENTBOARD_WHISPER_PYTHON` — a Python with `faster-whisper` (unset = no 🎤; this box: `/opt/conda/envs/env_pytorch/bin/python`, set in `/root/TermHub/.env`), `AGENTBOARD_WHISPER_MODEL` (default `large-v3-turbo`), `AGENTBOARD_WHISPER_LANGUAGE` (default `ko`; empty = detect).
- nginx config: `/etc/nginx/gateway.d/port_12019.conf` → proxy to `:3002` (backend binds loopback only; nginx is the sole ingress)
- Python venv: `backend/.venv` (Python 3.12 via conda)
- Node: system node with npm
- Process manager: supervisord (`agentboard` program), falls back to `nohup` in `deploy.sh`

## API Reference

### REST
- `POST /api/login` — `{pw}` → cookie
- `GET  /api/workers` — session list (local sessions only; remote arrive via WS mirror)
- `GET  /api/hosts` — machines available for spawn (`local` + connected agents)
- `POST /api/spawn` — `{cwd, cmd, host}` (host defaults to `local`)
- `POST /api/kill` — `{id}` (id may be `host:localId` for a remote session)
- `POST /api/remove` — `{id}`
- `POST /api/attach-all` — attach every local tmux session the app doesn't show → `{attached, skipped, live}`
- `POST /api/input` — `{id, text}`
- `POST /api/key` — `{id, key}`
- `GET  /api/browse?path=` — directory listing
- `GET  /api/files?path=` — file listing with metadata
- `GET  /api/file?path=` — read file
- `GET  /api/preview-base?path=` — `{prefix, dir, root}`: the signed address of an HTML page's project files
- `GET  /api/preview/{token}/{path}` — a file of that project (no cookie; the token grants it)
- `GET  /api/tex-project?path=` — `{root, pdf, exists, synctex: ok|missing|stale}`: a LaTeX file's main file (`% !TEX root`, its own `\documentclass`, or a main file beside it or one folder up that reads it, `\input`/`\include`) and the PDF beside the main file
- `GET  /api/synctex/edit?pdf=&page=&x=&y=` — a point of a PDF page (points from its top left) → `{file, line}`; `GET  /api/synctex/view?pdf=&file=&line=` → `{boxes: [{page, h, v, W, H}]}`. Answers carry `changed` (the line was reworded since); both 409 `{error: missing|stale|edited|new|removed|outside|none}` rather than guess
- `GET  /api/quarto-freeze?path=` — `{markdown, folder, results}`: the outputs a Quarto document's last run saved
- `GET  /api/file-stat?path=` — `{signature}` (mtime:size:inode) — cheap change poll for every open file
- `GET  /api/file-raw?path=&download=` — a file's bytes; `download=1` saves it under its name (attachment, size, Range); otherwise `X-File-Signature` names the version sent (as `/api/file-stat` does)
- `POST /api/upload?dir=&name=&upload=&offset=&size=&exists=ask|replace|keep` — one piece of an upload (body = the bytes from `offset`) → `{offset}` until the last, then `{path, name}`; 409 `{exists}` or `{offset}` (where the part really ends); without `upload` the body is the whole file. `DELETE /api/upload?dir=&upload=` drops a canceled upload's part
- `POST /api/file` — `{path, content}` write file
- `GET  /api/push/key` — VAPID public key (applicationServerKey)
- `POST /api/push/subscribe` — `{endpoint, keys, expirationTime}` store a browser push subscription
- `POST /api/push/unsubscribe` — `{endpoint}`
- `GET  /api/capture?id=` — full scrollback of a local session as plain text (for "전체 로그"; remote returns an error)
- `GET  /api/conversations/{id}?before=&after=&source=&limit=` — the session's transcript: the latest page, an older page (`before`), or what was appended since a page's `end` (`after`); `PUT` chooses one by hand when none is found
- `GET  /api/conversations/{id}/tool?at=&tool=&source=` — one tool run's input and output
- `GET|POST /api/session-view` — shared tabs: `visibility`/`order` (sessions), `tab-open`/`tab-close`/`tab-order`/`tab-select`/`tab-seed`, `workspace-add`/`-hide`/`-restore`/`-order`/`-seed`
- `GET  /api/health` — readiness probe (used by `deploy.sh`)
- `GET  /api/transcribe` — `{available}`: whether this server has voice input; `POST /api/transcribe/warm` — load the model while someone speaks; `POST /api/transcribe` — raw audio body (≤25 MiB) → `{text}`

### WebSocket (`/ws`)
- Client → server: `resize`, `active`, `resync`, `viewport`, `viewport-release`, `screen-only` (`{id, on}`: this page shows only the screen's bottom, so snapshots reach it cut to the screen rows), `session-sync` (`{viewRevision}`), `desktop-width`, `title`, `key`, `terminal-input`, `input`
- Server → client: `spawned`, `snapshot`, `screen`, `stream`, `status`, `removed`, `cwd`, `aiState`, `info`, `title`, `titles` (remote msgs also carry `host`/`hostLabel`)

### WebSocket (`/agent-ws`) — remote agents only
- Agent → hub: `register` (first frame, `{token, host, label}`), then the same events
  as Server → client above (bare local ids), plus `pong`
- Hub → agent: `register-ack`, the same commands as Client → server above (bare ids),
  plus `spawn`/`kill`/`remove`, `ping`

## Repo state (April 2026)

- GitHub: `https://github.com/ralbu85/AgentBoard.git`
- Default branch: `main` (renamed from `ui-revamp` during cleanup)
- Single source of truth: this directory. Old `v2/`, `v3/`, and stale feature branches were removed from the remote.
- The `/root/TermHub/` directory on the dev box is a stale local clone with the old monorepo layout — **don't push from there**, only this directory pushes.
