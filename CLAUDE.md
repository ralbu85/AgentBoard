# AgentBoard

**What it is for:** a document workbench where a person leads AI agents instead of handing them the whole job: keep each request small, check what an agent changed as soon as it lands, and write or guide in the document itself. The owner's conviction, from watching many agent-written documents: handing over the whole scope unchecked is where quality and time are lost, and this way is faster, better and more human. Weigh a feature against it; one that serves none of the three is a candidate to cut (in-app browsing was). All control goes through the agent's session.

Under it: a browser dashboard for AI agents in tmux sessions, on one machine or several.

## Architecture

**Backend**: FastAPI + uvicorn (Python 3.12)
**Frontend**: React 19 + xterm.js 5.5 + Zustand + Vite + CodeMirror 6
**Proxy**: nginx on port 12019 → backend on port 3002
**Terminal**: tmux sessions, capture-pane polling (80 ms active, 1 s background)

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
- `ended.py` + `routes_ended.py` — ending a session: what to ask about first, which conversation it had, and the list (`.ended-sessions.json`, 200) a new session resumes one from; when each session was last used (`/api/session-use`)
- `streamer.py` — pipe-pane FIFO streaming + capture-pane polling + state detection
- `state_detector.py` — idle / working / waiting detection from terminal output
- `tmux.py` — async tmux command wrappers
- `screen_guard.py` + `bin/claude` — a session's `claude` runs behind this relay, which keeps the rows Claude Code's repaints erase (stdlib only, its own process)
- `ws.py` — WebSocket endpoint, auth check, message routing, broadcast
- `conversations.py` + `routes_conversation.py` — an agent's transcript as the 대화 view shows it (messages, the agent's notes between them, one-line tool runs, commands), read from where the last read ended; the session's transcript comes from `task_titles.exact_source`; `antigravity.py` reads Antigravity's (`agy`) conversations, SQLite files of protobuf steps; `mentions.py` finds the files an agent's words name, for the page's links to them
- `routes_session_view.py` — what every device shows the same: session-tab visibility/order, each workspace's other open tabs, the workspace list, and the last tab picked anywhere (`.session-view.json`)
- `task_titles.py` + `session_activity.py` — what a session is called: its agent's own title for the conversation (`docs/task-titles.md`); `progress.py` — what it is doing, the same few words whatever its agent: the last request, the opening line of what was said since, the run under way (`redact.py` masks credentials in it)
- `briefing.py` + `routes_briefing.py` — a briefing for an assistant outside the app (`GET /api/briefing`): each shown session's state, its last request in one line, how its agent's last answer opens and closes, the tool run still open and how many files its folder changed; read-only, behind a key of its own (`.briefing.key`), not the cookie
- `drop.py` + `routes_drop.py` — what that assistant may hand over (`POST /api/drop`): a file into `_muse/` of a workspace the briefing shows, as a new file only, behind a second key (`.drop.key`)
- `routes_session.py` — REST: login, workers, spawn, kill, input, key, health, a page's drawing error into the log
- `routes_file.py` — REST: browse, files, read / write (text, and an edited document's bytes: `/api/file-bytes`, over the version it came from, the original kept in `~/.cache/agentboard/office/backup/`) / upload (path-traversal safe); `textfile.py` — a file's bytes as a tab's text and back (UTF-8, UTF-16, CP949, each saved in its own; anything else is binary and has no text); `office.py` — what an Office file holds, as text and tables, for one its editor can't open (an Excel book's sheets, a Word or .hwpx document's blocks, a deck's slides), read from its zip of XML; `convert.py` — LibreOffice (`/opt/libreoffice*`, or `AGENTBOARD_SOFFICE`) turning an old format (.doc, .ppt, .xls and their OpenDocument and RTF kin) into its OOXML successor for the editors to show read-only, and an .hwp rhwp can't draw into a PDF, once per version of the file, one run at a time
- `routes_preview.py` — read-only files of a previewed HTML page's project, under a signed expiring token (the sandboxed iframe has no cookie)
- `routes_tex.py` — a LaTeX file's main file and PDF, and where a spot of that PDF is in the source and back, from the SyncTeX map (`synctex` CLI); answered only for a map from the PDF's own compile, its lines followed into the source edited since through the copy the compile left
- `routes_lint.py` — Python lint: ruff on the tab's text, with the project's own settings or else mistakes only (E4/E7/E9/F), and 정렬 (`ruff format`); `texlog.py` — a LaTeX compile's .log read into errors and warnings by file and line (`/api/tex-log` in `routes_tex.py` puts them on the lines as they are now)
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
- `smoothScroll.ts` — scrolling the browser doesn't move by itself: gliding to a place, following an end, a wheel turned on another view
- `api.ts` — REST API fetch wrappers; `fileReads.ts` — reading a text file, once, also ahead of its click (`readAhead.ts`)
- `markdown.ts` — marked + KaTeX inline rendering
- `sanitize.ts` — DOMPurify wrapper for `dangerouslySetInnerHTML`
- `toasts.ts` — toast helpers
- `appUpdate.ts` — notices that a deploy replaced the build this page runs and offers a reload (saves open files first)
- `documentFlush.ts` — documents whose unsaved work lives in their own editor (Hangul, Word, Excel, PowerPoint): how to save each now, for a closing tab, a pane letting its editor go and a reload for a new build
- `transfers.ts` — every upload of the page in one queue (in pieces, resumed after a dropped connection) and the two ways to download (`downloadFile`, `downloadText`); `components/Transfers.tsx` shows it at the top of the notification column
- `types.ts`, `globals.d.ts` — shared types
- `components/Terminal/`
  - `TerminalManager.ts` — xterm.js lifecycle, mobile scroll, snapshot/screen application
  - `terminalTheme.ts` — a terminal's colours (the page's grey and text, 16 from the code colours), for xterm and the native text view
  - `TerminalPane.tsx` — terminal container + scroll-to-bottom button; an agent session opens on 대화 (`ConversationView.tsx`; the pages it keeps in `conversationPages.ts`; a message's Markdown and math in `conversationMarkdown.ts`, the files it names as links in `fileNames.ts`) with the terminal's live bottom under it (`TerminalTail.tsx`, `terminalTail.ts`), which also takes the keyboard
  - `InputCard.tsx` — input textarea + quick keys (a desktop folds them behind the keyboard button, remembered in `agentboard.input.keys`; phones always show them), and the mic button on desktop (`voiceInput.ts`: records, sends to `/api/transcribe`, puts the words at the caret)
- `components/Sidebar/` — workspaces with their sessions, state filter, mobile overlay; `OpenFiles.tsx` — the workspace's open files over the explorer (`Viewer/inView.ts`: what the panes show), and those closed last (`closedFiles.ts`)
- `sessionProgress.ts` — the one line under a session's name and the card over it, from `progress` frames; whether this device shows them (`agentboard.sessions.progress`)
- `components/SessionMenu.tsx` — what can be done with a session (숨기기, 종료), one menu for its row in the left list, its tab and the tab list; `endedSessions.ts` — ending one, or many, and opening one again, the same from everywhere; `SessionManager.tsx` — every session, the hidden, the ended (종료함) and those not used for a while (`UnusedSessions.tsx`)
- `components/Viewer/` — split layout, code editor, file content, PDF, Jupyter notebook (runs cells; markdown cells edit where they are rendered; cells move, change type, copy and undo; outputs in `NotebookOutput.tsx`), resizer; `diffLines.ts` — a diff's lines by kind (headers only before a file's first `@@`)
  - `DocSurface.tsx` — every text file tab (code, LaTeX, HTML, Markdown/Quarto): one toolbar (the file's kind mark, 보기 / 편집 / 나란히 / 원본, ↶, save state), one disk banner; a format only supplies its rendered view through `DocEdit`. Notebooks reuse its toolbar pieces and modes
  - `pageKeys.ts` — ← → turning pages and slides, and a page taking the keyboard when it shows or its tab is clicked
  - `ToolbarControls.tsx` — what every file's toolbar is made of (icon tools, zoom, a typed page), used by documents, PDFs and pictures; icons are `WorkbenchIcon`'s (`components/WorkbenchIcon.tsx`, every control's icon in the app)
  - `openFile.ts` — how a file opens, one place for the explorer, links, `\input` and names in a conversation (`OpenNamed`; a folder shows in the explorer): PDFs and pictures in their viewers, text by its extension (language, encoding), and what isn't text in `FileView.tsx`: audio and video play; a Hangul document is drawn by rhwp, the engine IeumOffice uses (`HwpView.tsx`, 보기), and edited in rhwp's own editor (`HwpStudio.tsx`, 편집: rhwp-studio in an iframe through `@rhwp/editor`, built from rhwp's source by `frontend/scripts/build-rhwp-studio.mjs`); a Word, Excel or PowerPoint file opens in BetterOffice's editor (`OfficeEditor.tsx`, one engine per format in `officeDocx/Xlsx/Pptx.tsx`, loaded with its first file; an old format read-only from LibreOffice's OOXML copy, `/api/office-convert`), or shows its text and tables where that can't open it; the rest offers the download
  - `documentFile.ts` — the save policy of a document in its own editor: its bytes as read, the editor's export written back a moment after an edit (`/api/file-bytes`, naming the version it replaces), a disk version loaded by itself only when nothing is unsaved; `ViewerPane` keeps the last three such editors mounted while another tab shows
  - `CodeEditor.tsx` — CodeMirror for every text file: full parsers for ~14 languages and CodeMirror's legacy modes for ~25 more (R, shell, TOML, Julia, MATLAB, Modelica, Fortran…, loaded when a file needs one), completion, closing brackets, multiple cursors, the file's own indentation, lint and 정렬; `DataTable.tsx` + `csv.ts` — a CSV/TSV file or an Excel sheet as a table
  - `lint.ts` — what the editor marks as a problem: Python through `/api/lint`, LaTeX through `texCheck.ts` (its pairs, as typed) and `/api/tex-log`, JSON by parsing it, JS/TS/CSS/YAML/HTML where their parser fails; the toolbar counts them and opens their list
  - `changeMarks.ts` — where a file changed outside its tab since the reader looked (an agent's write), counted from their last request to an agent in the workspace (`Terminal/agentRequests.ts`): new lines and words marked in the source (`CodeEditor`) and the rendered Markdown, what went shown above with 되돌리기; ↑ ↓ and 확인 in the toolbar (`ChangeNav`). A Word document's text and marks are `docxChanges.ts`, drawn over its pages by a plugin of its editor (`officeDocx.tsx`), what went in a strip above
  - `docSync.ts` — the one save policy: autosave (1 s after typing, at once on a committed edit), disk follow via `/api/file-stat`, conflict handling; `useFileChanges` reloads PDFs/images
  - `HtmlPreview.tsx` — HTML rendered view (sandboxed iframe, click-to-edit text); `htmlSource.ts` — parse5 source mapping for preview edits (lazy chunk); `htmlPreviewRuntime.ts` — the script injected into the iframe
  - `TexPdf.tsx` — a LaTeX file's rendered view: the PDF made from its document (`/api/tex-project`), a click on either side showing the other through SyncTeX (`/api/synctex/*`); `TexOutline.tsx` + `texOutline.ts` — the source's outline beside it (sections, abstract, appendix, references, `\input`s, and figures/tables by caption); a Markdown/Quarto document's `#` headings get the same 목차, which moves its rendered view (`MarkdownPreview goTo`) as well as its source
  - `MarkdownPreview.tsx` — Markdown/Quarto rendered view: click a paragraph, heading or list item to edit its text where it is rendered (other blocks and 원문 open the block's own markdown); `markdownBlocks.ts` — block → source-range map, Quarto rendering (front matter, callouts, columns, cells, includes, saved outputs) and block edits; `quartoSources.ts` — loads a Quarto document's includes and last run; `markdownEnhance.ts` — code colours and Mermaid diagrams; `markdownInline.ts` — a block's inline pieces (text / formatting / atoms) and their source, for editing it rendered
- `components/SpawnModal/` — new-session dialog
- `components/FileName.tsx` — a file's name where it may not fit: on one line without its middle (`CutName`), in a list whole on more lines where the screen is large (`FileName`); `components/HoverTip.tsx` — the whole of anything shortened, under the pointer or a resting finger (`data-tip`)
- `fileKinds.ts` + `components/KindMark.tsx` — what kind a file is (TEX, PDF, MD …, one colour per family), marked the same in the explorer, tabs and toolbars
- `components/FilePanel.tsx` — file browser; the one place files go up (upload in its header or on a folder's row, or dropped on a folder) and the row's download
- `components/PdfViewer.tsx` — PDF rendering (pdfjs-dist, lazy-loaded) with selectable text (`pdfText.ts`), links (`pdfNav.ts`: contents and references jump, web links open in a new tab), find across every page (Ctrl+F), Ctrl+wheel zoom, and memos (`pdfMemos.ts`): highlight a passage or draw an area, write the memo where it is, list them, 채팅에 넣기 (`Viewer/memoChat.tsx`, shared with text files); the comments written into the file itself (`pdfNotes.ts`: highlights and sticky notes) open where they are and are listed under the memos, read-only
- `components/Header.tsx` — status bar, + New
- `components/Slide.tsx` — what opens over the work on a phone (the session list and the files from the left, the tabs from below); `Viewer/PhoneTabs.tsx` — a phone's tab row and list; `Viewer/tabLook.tsx` — what a tab says of itself, for both that and the desktop's strip (`WorkspaceTabs`)
- `components/Login.tsx` — password login
- `components/Toaster.tsx` — toast container
- `components/ErrorBoundary.tsx` — a view that fails to draw shows its error in its own place (each pane's tab, and the app), and the server log gets it

## Commands

```bash
# Setup
cd /workspace/BALAB_Prof/agentboard
backend/.venv/bin/pip install -r backend/requirements.txt
cd frontend && npm install

# Build + restart (production)
./deploy.sh                                 # builds frontend, restarts server, polls /api/health, checks the SyncTeX wrapper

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
- `writeSnapshot` (capture-pane -S -2000) — whole on session switch, **atomically** (single `terminal.write`); while it stays in view, a desktop draws only the rows that changed or were added (`_paint`)
- When user scrolls up: new rows go in below and the view stays; a snapshot that needs a whole rewrite waits
- Adaptive cadence: active session = 80 ms, background sessions = 1 s, all of them in two tmux commands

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
- The server says what a browser may keep, and the gateway adds nothing: a build's asset named by its content (`assets/<name>-<hash>`) and a font folder named with its version (`fonts/pretendard-1.3.9/`; a new version goes in a new folder) for a year; `index.html` never; other static files checked each time; a file's bytes (`/api/file-raw`) kept but asked about each time (304); every other API answer `no-store` (`main.NoStore`). The gateway used to put `no-store` on everything (`port_12019.conf`), so each load fetched the app (950 KB) and its fonts (670 KB) again, and each look at a picture the picture.
- Fixed filenames (`app.js`, `index.css`) — no content hashes
- rhwp's WebAssembly (29 MB, a hashed asset) is sent gzipped by the server (the gateway compresses text types only) and kept by the page in Cache Storage under its hashed name (`rhwpWasm.ts`, shared by the viewer and the editor, which runs in this origin) (the gateway's `no-store` kept it out of the browser's cache when this was made). A new rhwp version is a new name; the old entry is dropped.
- The Office editors' WebAssembly and packed fonts (BetterOffice, ~6 MB per format, Noto Sans KR when a document has Korean) are kept by `sw.js` (`agentboard-engines-v1`, cache-first by their hashed names, at most 600). Nothing else of the app is.
- The Hangul editor's page (`frontend/public/rhwp-studio/`, ~40 MB, git-ignored) is built from rhwp's source at the tag of the `@rhwp/core` the app ships: `npm run build` and `npm run dev` run `scripts/build-rhwp-studio.mjs` first (a sparse clone cached in `node_modules/.cache`, skipped while its stamp holds). Missing, `/rhwp-studio/*` answers 404 so the iframe never loads the app.
- Cache-bust via `?v=<timestamp>` injected by `deploy.sh`
- **NEVER add client-side `setTimeout` auto-reload** — loops on slow mobile

### Server Startup
- Always run from project root: `cd /workspace/BALAB_Prof/agentboard && python -m backend.main`
- `start.sh` and `deploy.sh` handle this — use them, don't invent commands
- Module name is `backend.main` (no `v3.` prefix — legacy)
- `deploy.sh` polls `/api/health` for readiness, doesn't `sleep`

## Pitfalls — don't repeat these

> Each entry comes from an actual bug or scope decision. Read before "improving" the relevant area.
> Here each is a rule and its reason. How it was found (the incident, the user's words, what was
> measured) is in `docs/pitfalls/<area>.md`: a new pitfall gets both, the rule here and the story there.

### Terminal / rendering — [how each was found](docs/pitfalls/terminal.md)
- **Add rows to a terminal only where the snapshot continues what was drawn (`_paint`, `rowsGone`); else write it whole, once.** Added blindly, they stacked the scrollback at every switch. Written whole each time, 2000 rows were cleared and drawn again up to twice a second while a session wrote ("스크롤등이 부자연스럽고 느려"): 51 rewrites in 13 s of output, now one. The rows still there must be the same (50 at least); each carries its own style (`ownRows`), since tmux sends one only where it changes, and ends with a reset, or its background fills the next row.
- **Don't pipe raw `pipe-pane` output to xterm.** Escape sequences shred the scrollback; we poll `capture-pane` instead.
- **Re-snapshot when scrollback grew between polls; a `screen` frame can't carry it.** A fast burst (`cat largefile`) scrolls lines off before the next poll, and appending duplicates lines and misplaces the cursor. An atomic snapshot is the only correct option (`_poll_active`).
- **Don't use `#{history_size}` as the growth signal.** At the history cap tmux trims in batches, so the size can shrink while lines arrive. Compare the last 5 scrollback lines (`capture-pane -S -5 -E -1`).
- **Throttle growth snapshots.** A streaming session would send a 2000-line snapshot every 80 ms poll. `SNAPSHOT_MIN_INTERVAL` (0.5 s) gates them; keep the growth baseline while throttled so the growth is retried, not lost.
- **Don't rewrite the buffer while the reader is scrolled up.** It erases what is read and pins to the bottom; only rows added at the end may go in. `TerminalManager` keeps the latest one and applies it once the view is back at the bottom.
- **A gap below the last row doesn't mean the reader scrolled up (`BottomPin`).** A phone's keyboard, a taller input box, a rotation or a late font opens one with nobody scrolling; taken for reading, it held back every new screen until the reader went down by hand. Only a view that moved from where it was last at its end is being read, and `refit` puts the others back at the end.
- **`alternate-screen off` also blocks the exit sequence, so a pane already inside gets stuck.** Restarting the app doesn't help. While a pane reports alt-screen, the streamer grants a window-local `alternate-screen on` and removes it once the app leaves (`_update_info`, `tmux.allow_alt_screen_exit`).
- **A `.bashrc` `cd` overrides a `bash` session's spawn folder; it isn't tmux.** This box's `/root/.bashrc` guards its `cd` with `[ "$PWD" = "$HOME" ]` (machine config).
- **Keep Ctrl/⌘+B out of the terminal (`isSidebarKey`).** It toggles the sidebar, and Claude Code 2.1.322+ binds it to sending the conversation to the background. ← at Claude Code's prompt opens its agents list (its own `leftArrowOpensAgents`); Esc returns.
- **A mouse's notch glides, in the terminal too (`smoothScroll.turn`).** xterm.js moves the history five rows in one step, and draws whole rows only; `turnHistory` eases it and shifts the drawing by the part of a row left (`shiftRows`), to rest on a row. Its own `smoothScrollDuration` is not used: it also animates `scrollToBottom`, and `isScrolledUp` then takes following for reading.
- **Don't trust Playwright/CDP touch direction.** It's inverted vs real devices. Verify on a phone.
- **Don't tune polling globally.** Adaptive only: active fast, background slow.
- **Send `screen`/`snapshot` only to the session's viewers; broadcast the light frames.** Multi-KB frames to every browser cost phones their data (`_viewers_of`). Grid tiles refresh through `resync`'s direct reply.
- **Cap live xterm instances (`MAX_LIVE_TERMINALS`, LRU: mobile 4, desktop 12).** Each holds a ~10k-line buffer. Never evict the active session or a visible tile.
- **Deep scrollback goes through `/api/capture` (전체 로그), not a bigger snapshot.** xterm can't prepend, and a larger `SNAPSHOT_HISTORY` bloats every frame (`openLogTab`; desktop, local sessions).
- **Send the cursor with every capture.** `capture-pane` has none, so typing would land at the end of the content. `tmux.capture_with_cursor` chains `display-message` onto the same call and `streamer._cursor_suffix` appends a relative move; a cursor move alone counts as a change.
- **Activate `@xterm/addon-unicode11` (`unicode.activeVersion='11'`).** xterm's default widths disagree with tmux on some emoji and shift every border after them.
- **Never resize a running session; fit the display to it.** Every width change damages its history beyond repair: Claude Code redraws from the top and tmux re-wraps, which broke tables and the middle of long answers ("매번 표가 깨져"). A session gets its width once, at spawn (`new-session -x -y`); `viewport` only registers a viewer; a narrower pane re-wraps the output itself (`_paintPane`, `reflowFrame`).
- **Claude Code's repaint after a compaction erases rows in place; `screen_guard.py` keeps them.** A session's `claude` (`backend/bin` first on PATH, `tmux.session_env`) runs behind the guard. It holds a `\x1b[H` + `\x1b[2K\x1b[1B`… repaint, finds the rows it would lose (`lost_rows`) and moves them into history first. Only sessions spawned since have it; process lookups pass over `agentboard-guard` to the real Claude Code.
- **Repair history a resize already damaged on display, not in tmux.** `fitHistoryTables` (desktop) and `reflowFrame` (phone, narrow panes) rejoin soft-wrapped box tables, cut the redraw seam (`splitRedrawSeam`) and rejoin rows broken at the old width (`brokenTableRows`). `tmux._with_soft_wraps` must accept a wide glyph pushed off the last column and an empty continuation row, or every wrap in the frame is lost.
- **Keep re-wrapping cheap; it runs on every snapshot.** Parse each SGR sequence once, don't split rows that fit, keep 5000 wrapped rows (`wrapText`).
- **Claim the new-session width from recent input, never from `document.hasFocus()` or heartbeats.** A browser left open elsewhere still reports focus, and two machines fought every 5 s. A claim sets only the width new sessions start at.
- **Cut a capture's lines by whole strings and remember them (`tmux._cells`).** Measured letter by letter, a 2000-row snapshot held the server's one thread for 0.13 s, twice a second while the session in view was writing, and every click and key of every page waited behind it. Now 40 ms the first time and 10 after.
- **A key wakes the polling loop (`streamer.typed`).** The look taken right after a key comes before its program has drawn it, and a session at rest is looked at once a second, so a typed letter showed after 0.56 s (median, up to 1 s). Now the loop looks again 30 ms after the key and stays quick while someone types.
- **Read every session in one tmux command, never a command for each (`tmux.every_info`, `tmux.tails`).** Two for each of 20 sessions were 40 processes a second and most of the server's CPU (304 ms a round against 20). An empty `every_info` means the server is down; tmux stops a command line at a session that is gone, and `tails` goes on after it.
- **Name a tmux session exactly (`tmux.exactly`, `=term-4:`).** A bare `-t term-4` also finds the only session that starts with it: with `term-4` gone, its keys were typed into `term-48`, and ending it ended `term-48` (tried on tmux 3.0a).

### Conversation view (대화) and the terminal's bottom — [how each was found](docs/pitfalls/conversation.md)
- **An agent's text comes from its transcript; the terminal can't give paragraphs back.** Claude Code ends every row with a newline (tmux marked 0–1 of ~3000 rows soft-wrapped), so any re-wrap is a guess ("여기저기서 깨진다"). Agent sessions open on 대화; one whose transcript isn't found falls back to the terminal.
- **터미널 lasts while its session is in view; never remember it.** Kept per device (`agentboard.output.view`), one click opened every agent session on the terminal and looked like an undone update.
- **Find the transcript through Claude Code's per-process registry, never the newest file.** `task_titles.exact_source` reads `~/.claude/sessions/<pid>.json` and checks the process start time (27 of 31 live sessions; open descriptors matched 4).
- **Of two agents under one shell, show the pane's foreground job.** A hand-picked conversation never follows `/clear`. `task_titles.foreground` keeps the agents in the shell's foreground process group (`tpgid`, through a `screen_guard` relay).
- **Bind `agy` by its presence lock, never an open conversation file.** After `/clear` it keeps the old file open but moves `presence/<id>.lock`. A step is written again while it runs (status 2, 8; 3, 6, 7 are final), so `end` is the first step that may still change (`antigravity.py`).
- **Read a transcript from where the last read ended (`?after=<end>`).** The first version scanned 3.6 GB of transcripts and parsed 4 MB per viewer every 3 s.
- **A page carries messages, the agent's notes and one-line tool runs only.** Conversation text is ~1.5% of a transcript. A run's input and output load when it is opened (`/tool`); reasoning is never shown.
- **What Claude says between its tool runs is in the transcript as `thinking`; show it.** Newer models write those notes as a `thinking` block with text and leave the reasoning itself blank, so leaving out every `thinking` block left 대화 with the last answer only ("중간실행기록이 왜 대화모드에서는 나오지 않지? 마지막 결과만 나온다"). Follow the API's own rule, "show every thinking block that has text" ([progress updates](https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates)); don't guess by length or shape.
- **What the reader types while the agent works is an `attachment` (`queued_command`), not a `user` record.** None of the 55 typed in 45 days was shown in 대화, and the answers to them stood there unasked. It is a request like any other (`latestRequest`, the briefing).
- **The transcript's format is the agent's own and may change with any release; what goes missing goes silently.** Claude Code's docs say so and name no supported way to follow a running session. A record this reader can't follow shows nothing and never stops the page. After an agent's update, or when something seems missing, compare 대화 with the terminal.
- **List the tool runs of the turn being read; fold a turn when the next request is sent, not when it ends.** A fold named only its last run, and folding at the end would move the page under the reader. A group lists its last 10 (앞의 N개 더 보기), and an earlier turn's fold counts its runs by tool. An interruption is a notice, not a request, or it would fold the work it stopped (`latestRequest`).
- **A tool's line says what the run is for (`_summary`):** the agent's own words when it gave them (`description`, agy's `toolSummary`), else a plan's progress, a question, a file by its end or the command. A command starts with `cd` and variables and is cut before it says anything.
- **What exists only on the terminal stays live under the conversation (`terminalTail`).** Status line, input box and questions; numbered choices become buttons. Lines hanging under a status line (agy's `└ …`, Claude's `⎿ Tip`) belong to it.
- **The conversation takes the keyboard as the terminal does.** A click (not a selection or a control) focuses a hidden field in `TerminalTail`, and keys go as `terminal-input` bytes (`keyInput`). Send text once the IME commits it and never empty the field mid-composition (`typing`). Phones keep the input card.
- **Hold the conversation at its bottom until the reader scrolls up.** The strip, code colours and diagrams change heights after a page lands; a ResizeObserver keeps a view that was at the bottom there.
- **Glide to what is new; let go at the first pixel up (`ConversationView.scrolled`, `smoothScroll`).** New messages threw the view down at once, and within 24px of the end a reader going up was pulled back. A glide stops for the reader's wheel, finger or scrollbar. A message the reader sends takes the view to its end and is looked for right away (`requestListeners`).
- **The wheel works over the whole pane.** Over the strip and the input card (up to half of it) nothing moved; it now turns what is read (`TerminalPane`, a passive listener; what scrolls by itself there keeps it).
- **Earlier messages come by themselves near the top, and go in when the view is at rest.** Placed in the same task as they are drawn (`flushSync`): a frame later, the page had jumped.
- **Lay the conversation out like a document: left-aligned, text at `--measure`.** A centred column floated apart from the toolbar and input. Tool runs (4× the messages) are muted; colour marks only one running or failed.
- **Math in a message is KaTeX's own markup, set in after the log's markup is cleaned.** Cleaning strips every `style` and `svg`, which KaTeX places subscripts, fractions and spacing with and draws roots in. `conversationMarkdown` finds math as agents write it (`$…$` by Pandoc's rule so money stays text, `$$` right after a sentence's line, `\(…\)`, `\[…\]`, `|` inside math in a table), leaves placeholders, and `putMath` fills them last. One tilde is a range (`1~3`), not a strikethrough.
- **A file an agent names is a link when it is here, and only then (`mentions.find`).** Names in code and links to files did nothing ("파일 하이라이트 된거 클릭하면 열수있게"). Agents name a file whole, from their folder, from a folder inside it or by its name alone, and a quarter of what looks like one is a branch, a model's name or gone, so the server looks: the path itself, then what the agent's own tools touched, then every path in the workspace that ends so. Several files with the name are a list to choose from, never a guess.
- **Look names up in a process of its own, for a bounded time.** `find` walks the workspace (62,000 entries: 0.4 s; stopped at 4 s and not tried again for 10 minutes) and only a name's first hits are checked: 13,000 paths once ended in the names asked for, and checking each took 5 s.
- **A named file opens beside the conversation when a pane there shows files (`besidePane`), else over it, and coming back returns to the place being read (`left`).** Opened any other way a conversation starts at its bottom.
- **The strip needs screens, not history, and says so before its session is turned to (`ws.notifyActive`).** Said after `active`, every turn to a session first brought its 2000 rows (400 KB, 63 KB packed) down the reader's link, ahead of the conversation. The server doesn't work out history no viewer shows (`streamer.shows_history`).
- **A conversation read before shows at once (`conversationPages`); only what was added since is fetched.** Each turn to a session started empty and waited a round trip or more, 100–270 ms on a relayed link ("앱 반응성 더 빠르게 못하나"). The same for the strip's last screen (without its answer buttons), the names found as links and the drawn messages. The workspace's other conversations are read ahead one at a time, and one the pointer rests on right away (`readAhead.ts`, `data-warm-session`/`data-warm-file`).
- **While the agent's screen moves, its transcript is read each second; otherwise every 2 s.**

### Tabs across devices — [how each was found](docs/pitfalls/tabs.md)
- **Open tabs are shared (`.session-view.json`); the tab in view is not.** Following another device's pick live would make two screens pull each other. A device that comes back continues on the last pick made elsewhere (`continueElsewhere`). Diffs and captured logs stay local.
- **The shared list starts as the union of every device's tabs (`shareKeptTabs`).** First-come seeding closed tabs open only on another device. Mark it done (`agentboard.tabs.merged`) only when every workspace was accepted.
- **A tab from another device arrives `pending` and reads its file in parallel.** One that can't be read stays `missing`, so the list doesn't keep re-adding it.
- **Never let a shared list close a tab being edited here.** It is shared again, once per list that left it out.
- **Ignore lists older than this device's unanswered change.** Changes go one at a time with a 15 s timeout each; `session-sync` sends the view only when its revision changed.

### File editing (DocSurface, previews, notebooks) — [how each was found](docs/pitfalls/file-editing.md)
- **Don't write the iframe's DOM back to the file.** Page scripts rewrite their own DOM. Each start tag gets a `data-ab-i` ordinal (parse5 offsets, the browser's tree construction); an edit replaces only that element's source range.
- **Where scripts changed an element's markup, edit its text, not its HTML (`editText`).** Quarto and reveal pages add anchors, classes and rendered math, so comparing HTML refused nearly every edit. The change goes into the source's own text pieces, found by the text around it (only if that occurs once), against a preview of the current source; text a script filled in is refused.
- **Write every preview commit as a text change when the element's text equals the source's (`applyPreviewOp`).** Chrome puts a word typed after a `<b>` into the `<b>` (a section name landed inside a number circle). The page then gets the element as the source now has it.
- **A preview iframe swallows a dragged tab.** While a tab is dragged (`body.dragging-viewer-tab`), iframes in panes get `pointer-events:none`.
- **A clicked tab gives its page the keyboard; the tab bar keeps ← → Home End.** `useTakeKeys` focuses the page when it shows (opened from a list too) and on a mouse click of its tab, so → changes slides, not tabs; a tab reached by keyboard keeps the keys, and nothing is taken from a field being typed in.
- **← → turn pages in every paged view through one hook (`pageKeys.usePageKeys`): PDF, Hangul 보기, Word 보기, PowerPoint.** A window listener, so the arrows work after a click on the toolbar or a list too; only the pane in use answers. A zoomed page scrolls to its edge first; ↑ ↓ scroll, and turn where a page shows whole. An editor's caret would take the arrows after a click on the text, so Word and PowerPoint ask first (`first`): always in 보기, in PowerPoint's 편집 only with nothing picked. PowerPoint's list of slides scrolls with the slide in view (`officePptx.follow`); its editor only marks it there.
- **Parse the file behind the same head the iframe sees (`SHAPE + file`).** Alone, its ordinals name elements the iframe doesn't have.
- **Don't reload the preview for preview edits.** A reload sends a deck back to slide 1. Edits are answered with patches; reload only when the rest would parse differently or the iframe is stale. Disk changes do reload, with scroll and hash restored.
- **A previewed page loads its project's files through a signed address, not the cookie.** The sandboxed iframe gets no cookie. `/api/preview-base` issues `/api/preview/<token>/` for the project (read-only, a day, dot-files refused, `CSP: sandbox`); the page's CSP allows that prefix and common CDNs only. With a `<base>`, the runtime moves same-page fragments itself.
- **Keep the injected runtime (`previewRuntime.toString()`) self-contained.** No imports or module-scope references, nothing that reads `</script`; messages carry a per-load token.
- **The runtime absorbs `history.pushState`/`replaceState`.** A srcdoc page can't change its URL; the SecurityError stopped decks at startup. It keeps the fragment for a reload.
- **Edit mode claims a click only for text it would edit.** Controls (buttons, fields, `summary`, ARIA roles, block links) and symbol-only text stay the page's.
- **Use `contenteditable="plaintext-only"` and swallow page events while editing.** Rich mode inserts spans and `<div>`s; deck handlers turn arrows and Space into slide changes. Enter checks `isComposing`.
- **Never give bytes that aren't text an editable tab.** `/api/file` decoded every file as UTF-8 with replacement characters, so a small `.docx` or `.pkl`, or a Korean CSV in CP949, opened as garbled text, and one keystroke's autosave would have written that over the file. `textfile.decode` reads UTF-8, UTF-16 (by its mark) and CP949 and `POST /api/file` writes each back in its own encoding (a character it can't hold is refused); anything else is `binary` and opens as a file tab.
- **Hangul in rhwp (its viewer and its own editor), Word, Excel and PowerPoint in BetterOffice's editors; LibreOffice only converts.** Wanted: view and edit them like IeumOffice ("나는 그것처럼 깔끔하게ㅜhwp 엑셀 파워포인트 보고 편집까지 원해"), Google Docs level, not 100% ("구글닥스정도를 원하는서다 rhwp는 그냥 사용하몈 되고"); LibreOffice's PDFs looked broken ("리브레는 깨지고 이상해"). Carrying IeumOffice's own sheet, slide and Word apps over meant 100k–250k lines and a Rust sidecar, too heavy. BetterOffice (Apache-2.0, Rust/WASM, React editors) was chosen for all three after Word/PowerPoint editing had no famous light option ("검증은 덜 돼도 편집", then "통일하는게 낫지 않나"); it is young (0.6, from July 2026), so versions are pinned exactly. rhwp's SVG pages each name their clip paths `clip0`…, so `pageNode` prefixes them per page; an .hwp rhwp can't draw offers LibreOffice's PDF.
- **A document edited in its own editor is written back by version, never merged, and its original kept first.** Bytes can't be merged: a disk change loads by itself only when the tab has nothing unsaved, otherwise autosave stops and the reader picks (`documentFile`). Each write names the signature it replaces (409 otherwise) and must be the format its name says (OLE for .hwp, zip for the rest). The tab's first write copies the file to `~/.cache/agentboard/office/backup/` (not a `.bak` beside it: git and agents would see it). An .hwp is written only when the engine reads back what it exported with the same page count (`exportHwpVerify`); a password-protected one isn't written.
- **Keep a document's editor mounted while another tab shows; close it through its save.** Unmounting loses its unsaved work and undo, and reopening takes seconds. `ViewerPane` keeps the last three hidden (`display:none` keeps rhwp's iframe alive), never letting go of one with unsaved work; closing a tab or reloading for a new build saves it first (`documentFlush`).
- **A new version from disk opens where the reader was.** An agent's write reloads a document tab, and a fresh editor opened on page 1, slide 1 or A1 (the Hangul studio also rebuilt its iframe for seconds). `useDocumentFile`'s `beforeReplace` notes the place (`OfficePlace`): Word's page, a deck's slide (`initialSlide`), a workbook's sheet and selection (read-only plugins); the studio loads the new version into its iframe and puts its scroll back; rhwp's 보기 swaps pages in place, keeping zoom and scroll.
- **Ask rhwp-studio whether the document changed with `commands.context().isDirty` after input, not `getDocumentState`.** That one exports the whole document to hash it on every call. Ctrl+S in its iframe is caught on the iframe's window (same origin); the studio leaves it to its host in embed mode.
- **Build rhwp-studio from rhwp's source at the engine's tag; never load it from rhwp's website.** It isn't on npm, and `@rhwp/editor` defaults to the project's site, which would put every document into a third party's page. It's built against the `@rhwp/core` the app ships (no Rust), its AI assistant and font CDN off, its engine bytes from the page's cache (`agentboard:rhwp-wasm` patch).
- **Run LibreOffice with its own program folder as `LD_LIBRARY_PATH` (`convert._env`).** With this server's conda and system paths first, both `/usr/bin/soffice` and `/opt/libreoffice25.2` died with `libreglo.so` not found. It locks its profile, so one conversion runs at a time, and a stuck one is killed with its process group after 120 s.
- **A file's tab opens on the click, its text when it comes (`pending`), and each text is read once.** The click did nothing visible until the whole file had arrived; clicking one already open read it all again first; and a second after opening, the first poll read it a second time, not knowing the version it had (`fileReads.signatureOf`, from `/api/file`'s `signature`). After a reload the tab in view is read first and the others one at a time: asked for together, the one being waited for came last.
- **One function decides how a file opens (`openFile.openPath`).** The explorer had two copies of the open code and links a third; a file over 500 KB of a kind they didn't list did nothing when clicked, and JSON was pretty-printed on open, so the first edit rewrote the whole file's layout. JSON shows as written; 정렬 lays it out when asked.
- **One surface, one save policy; don't give a format its own.** Per-format toolbars and save rules left nobody able to predict saving. `DocSurface` owns modes, undo, save state and the banner; `docSync` owns saving and disk follow; a format adds a view that edits through `DocEdit.apply` and pauses with `setPaused`.
- **원문 means the part being edited, in its source**, everywhere: a markdown block's markdown, an HTML element's range in 나란히 (`DocEdit.showSource`), a notebook cell's markdown.
- **Editing is a mode, not a switch on top of the preview.** 보기 never edits on a click, 편집 edits where it is rendered, 나란히 adds the source, 원본 is the source; notebooks have 보기 / 편집 / 원본 ("모드를 구분하던지 해"). `useDocMode` remembers each kind's mode.
- **Every save goes through `store.saveTab`.** It chains writes per tab, so no two carry the same `expectedVersion`; a closing dirty tab saves instead of asking.
- **When the tab and an agent both changed a file, merge; ask only when they changed the same lines.** A reader's save once put back a TOC line an agent had just fixed. `docSync.rebase` merges by lines (`merge3`) against the tab's `disk`; autosave writes the result and drops undo steps that predate the agent's write.
- **Mark what changed outside a tab against what the reader had seen, not against the last version; start again with each request.** An agent writes a file in several steps and the reader edits between them. `changeMarks` keeps the text the reader saw and carries their own edits into it (`mergeOver`), so marks add up across one answer's writes, never mark the reader's typing, and a change the reader edits counts as checked. Kept until 확인, they piled up over rounds of comments and rewrites ("지난번에 바뀌었던것도 다시 나타나는"): a request sent to an agent in the tab's workspace since the last write (`agentRequests`: a message, or Enter after typed text; not a lone Enter, a menu's digit or a one-key answer) makes the next write start from what the tab showed. 확인 or closing the tab clears them. Text files and Word documents so far: notebooks, an HTML page's view, PDFs, Excel, PowerPoint and Hangul documents don't mark yet.
- **Draw a Word document's marks over its pages, never into the document.** The worry was the marks changing the text's colour ("하이라이팅 자체가 본문을 색갈로 변경시켜버릴까봐"). Word's tracked changes live in the document and would be saved; `compareDocx` returns the old file with text revisions only, so accepting them all would drop the agent's other changes. `docxChanges` compares the engine's text (body paragraphs, then table cells: the engine doesn't say where a table stands) and a BetterOffice plugin draws the marks in the editor's overlay layer; 되돌리기 is one edit batch of each paragraph's changed middle. Fields are left out of that text: a comment's anchor reads as one (U+FFFC, atom kind `field`), and a document rebuilt without the reader's comments marked every paragraph that had one; marks and 되돌리기 map back to the engine's offsets (`DocxPara.at`). The editor runs a plugin's events one at a time and stops a plugin whose handler or `run` action throws: catch inside both.
- **Keep a warm Word engine waiting while a Word document is open.** Each version an agent writes opens a new editor, and a new engine starts cold: a worker to start, its code to load, and a first save 4× slower (537 ms against 120–140 ms for a 30 KB letter, in Node), so opening and typing felt slow ("렌더링이나 처리하는 속도가 좀 느린거 같은데"). `officeDocx` holds one spare 2 s after an editor is ready (`preloadDocxEngine`, warmed by a run of its own, kept by the internal `retainPreloadedResidentEngineWorker`), which the next editor takes; it goes 30 s after the last Word editor closes, and phones don't keep one. An Office editor's code loads while its file is read, not after (`OfficeEditor`).
- **Save an Office document after 4 s of quiet, and at once when the reader asks an agent.** An export runs in the editor's worker in one piece (no yield) and keys typed meanwhile wait behind it; at 1.5 s a pause to think ran a save into the next words ("문서안에서 직접 수정하거나 할때 반응속도가 좀 느린거 같은데"). A request to an agent (`agentRequests`) saves every waiting document first, so the agent reads what the reader sees. Word's marks read the text after 1 s of quiet, not at every pause between words.
- **Draw a Hangul document's pages one step per task, the page nearest the view first (`drawQueue`).** rhwp lays a page out in 10–250 ms and sanitizing its SVG (200–800 KB) takes as long again; drawn in a layout effect as each page came near, a scroll that brought several near held the page. A drawn page stays, under `content-visibility:auto`.
- **Store a tab's place once scrolling rests (`LeafPane.rememberView`, 300 ms).** Each store update renders every pane again (a terminal, a conversation, kept editors) and writes localStorage twice; text views sent one per scroll event. A view that restores its place inside the tab keeps it itself (`DocSurface`'s scroll), since the store lags by that rest.
- **A conflict stops autosave until the reader picks a version.** Same lines, an insert next to the other's change, or a diff over 2000 edits. Retrying would 409 every second; saving unchecked would erase the agent's write.
- **Poll `/api/file-stat`, not `/api/file`.** Every open file checks once a second. PDFs and images reload once the signature holds still for a tick, or a PDF being written loads half-finished.
- **A Markdown page goes on following its file behind another tab, and draws only the blocks that changed (`patchHtml`).** Going between the conversation and the document, the page was drawn anew each time: the old text first, every picture fetched again (2.5 MB, under the gateway's `no-store`), the new text waiting behind them on a slow link and thrown away when the reader left before it came ("에이전트가 수정후 바로바로 안바뀌는데"). `ViewerPane` keeps the last three mounted (`keepsPage`), looking at the disk every 3 s while away; text that arrives after its tab closed is still taken; a picture is asked about (`checkPictures`) and fetched only when it was drawn again.
- **An open edit that holds a new version back says so; one nobody typed in lets go after 5 s (`untouched`).** Held in silence, the page looks broken.
- **A document's 새로고침 reads the file from disk first (`DocEdit.reread`).** Polls time out after 10 s, reading a file after 60 (`quietJson`). For Markdown/Quarto it also reads includes and saved outputs again and gives pictures a new address (`_r`).
- **Check a PDF the page kept against the disk when it is shown again.** `pdfCache` kept parsed PDFs across tab switches, so a paper recompiled while away came back old. `/api/file-raw` names the version it sent (`X-File-Signature`) and `useFileChanges(path, shown)` compares the disk with what is on screen. The browser cache was never the cause (the gateway sends `no-store`).
- **A LaTeX source is prose, not code.** The code look (13px D2Coding, full width, One Dark) made papers unpleasant to edit. `CodeEditor prose`: Pretendard 15px (`agentboard.cmFont.prose`), a 50em column, the text in the text colour and the markup in the code colours (`proseHighlight`, `texMarks`), `\section` lines as headings. 글꼴 picks Literata, Source Serif 4 or Atkinson Hyperlegible Next (Latin only, versioned `fonts/`, fetched when picked), and the editor measures again once a face loads. `.sty`/`.cls`/`.bib` stay code.
- **Code has one set of colours, the app's (`--syn-*`).** One Dark (its own blue-grey ground, purple keywords) in editors, a GitHub palette in previews and a third in notebook cells made code look pasted in from elsewhere ("전체 색감은 앱과 통일"). `CodeEditor` (`editorTheme`, `codeHighlight`), `.hljs-*` (file previews, documents, the conversation's code blocks) and the terminal's 16 colours take them.
- **Lint Python with ruff as the tab holds it; without the project's settings, mistakes only.** ruff 0.17's own defaults turn on ~400 rules (import order, modernising): noise over research code. With no `ruff.toml` or `[tool.ruff]`, `/api/lint` runs `--isolated --select E4,E7,E9,F`. A safe fix is offered as 고치기 and applies only to the text it was found in.
- **Check a LaTeX source's pairs as it is typed; leave what lives in other files to the compile.** `codemirror-lang-latex`'s own linter (on by default) asked every `\input` file for `\begin{document}` and every `\ref` for a `\label` in the same file; it is off. `texCheck` matches environments, braces and math, and skips what TeX doesn't read, definitions' bodies and `$…$` inside `\text{}` in math (over 266 papers here, one template's `.sty`-defined verbatim was all it flagged).
- **A compile's log marks only lines it can place.** `texlog` follows the log's parentheses to each file and joins lines TeX broke at 79 bytes. `/api/tex-log` carries its lines to the tab's text through the compile's copy (as SyncTeX does), or from the file if unsaved since; a line rewritten since is dropped (it may be the fix), and a file saved since without the copy gets none.
- **A LaTeX file travels with its PDF; a click on either side marks the other through SyncTeX, never a guess.** A `.tex` tab opens on 나란히 (PDF / 나란히 / 원본) with the PDF beside its main file (`% !TEX root`, or a main file beside it or one folder up that `\input`s it). Both marks stay, in one colour, until the next link; a source line's stacked boxes merge into one soft block ("pdf 하이라이팅이 너무 지저분"). Matching words was removed: a match placed by its neighbours was right half the time ("로버스트하지 않으면 적용하면 안된다").
- **Compiles write a map only through the wrapper, which is machine config (`tools/synctex`).** pdflatex, xelatex, lualatex and latex in `/usr/local/bin` add `-synctex=1`. `install.sh --check` says whether new sessions compile through it; `deploy.sh` runs it, and the PDF pane says when recompiling wouldn't help (`wrapped`). A map counts only when written within 10 s of the PDF; a compile by absolute path, on another PC or in its own service (Aldine) has none.
- **Follow the compiled lines into the edited source; don't refuse every edit.** Saving right after a compile is normal ("위치 연동 안되는데?"). The wrapper copies the `.tex` files the map names (`~/.cache/agentboard/synctex/<sha1 of the map's path>/`), and a line diff carries the map's lines to the source: an unchanged line exactly, a same-size rewrite flagged, a line written since `new`. Without a copy, an edited source is refused.
- **목차 lists what the source's own commands mark and leaves out what TeX doesn't read** (comments, `\iffalse`, before `\begin{document}`).
- **Number a rendered document's lines from its blocks, where they are laid out (`placeLines`).** Pictures, zoom and width move blocks, so numbers computed from the source drift. The margin sits outside the zoom; 줄번호 hides it (`agentboard.md.lines`).
- **A memo may have no lines; mark only lines the file has (`memoLines`).** A passage picked in a rendered Markdown view that isn't one exact piece of the source is saved as 0–0 (선택 문장), and a file can shrink under a memo. CodeMirror's `doc.line(0)` throws, and from the memo highlight that emptied the whole page ("앱이 화면이 검은화면으로"), again on every reload.
- **A memo put into the chat leaves the file's list (`MemoChatButton onPut`).** 채팅에 넣기 wrote every memo of the file into the input each time, so a second round of comments carried the first round's again ("예전에 넣었던 메모가 지워지지 않고 계속 채팅에 전달된다"), on lines the agent had since moved. Text files clear their list; a PDF drops the memos that went and keeps highlights with nothing written.
- **Esc keeps the text in every inline editor; only 취소 drops it.** With autosave, Esc-as-cancel was the one way to lose typing.
- **Give a notebook below 4.5 cell ids by upgrading it to 4.5, ids derived from each cell's type and source (`with_cell_ids`).** The 4.0–4.4 schemas refuse a cell `id`, so one added cell made a quarter of this machine's notebooks unsavable; nbformat's random ids would make every reopen look like a conflict. Validation relaxes added properties (Colab's `errorDetails`).
- **Put a notebook output's HTML in its own shadow root.** Sanitizing leaves `<style>`, and one output's `body{…}` restyled the whole app; pandas Styler needs its styles, so they stay, scoped. Streams fold `\r` and `\b` as JupyterLab does (`fold_stream`), or a progress bar fills the output limit.
- **A PDF's links and find are the viewer's own.** Links come from each page's annotations (`pdfNav`); only http(s) opens, in a new tab, and a link click doesn't reach SyncTeX or memos. The browser's find sees only the text layers near the view, so 찾기 searches every page's text (`pdfText`).
- **Notebook autosave must not be an operation (`autosaveNotebook`).** An operation makes the cells read-only and eats keystrokes. It skips running cells; a disk change loads by itself only with no unsaved work and no kernel.
- **A notebook markdown cell is a `MarkdownPreview` with its own `DocEdit`; don't give cells another editor.** `NotebookView.cellDoc` finds the cell by `id` and autosaves at once; ↶ is per cell and refuses when an agent changed the cell since. Cells are read-only during a run.
- **Map markdown blocks to source ranges (`data-mb`); a container whose lines don't map stays read-only** rather than guessing.
- **Never write rendered text back as markdown; it has lost the `**`, `$…$` and `[@key]`.** `markdownInline` lexes the block into text pieces, formatting wraps and atoms, which must render back to the text on screen; anything else opens as markdown. `inlineModel` refuses a block that wouldn't read back byte-identical.
- **Write nested lines back with the source's own prefixes (`MdBlock.prefixes`).** `>>` quotes, lazy lines and code indentation would otherwise change on every save.
- **Don't re-render the document under an open block editor.** `MarkdownPreview` freezes what it shows and holds disk loads through `DocEdit.setPaused`. The page's markup is set by `patchHtml`, not by React: a kept block's element carries its colours, diagrams and new `data-mb` number.
- **Pair a Quarto document's saved outputs with cells by number, not order (`useQuartoSources`).** The run leaves out cells that show nothing or have `include: false`, so order shifted every later output. A cell whose code differs from the run's is labelled older.
- **Code colours and Mermaid diagrams come after the render and change no text or block (`markdownEnhance`).** A diagram is an `<img>` of the SVG inside the block's `<pre>`; `mermaid` loads only when a document has one.
- **Quarto is rendered approximately, in the browser.** Cells aren't executed and OJS doesn't run; `quarto render` per edit takes seconds and gives no source map. CRLF files render read-only.

### File transfer — [how each was found](docs/pitfalls/file-transfer.md)
- **Upload in 16 MiB pieces through the page's one queue (`transfers.ts`), never as one body.** One request was capped at 100 MiB for no reason and died when the workspace switched. A dropped connection or a deploy costs one piece (it continues from the server's 409 `{offset}`); the only limit is 512 MiB left free, and only leaving the page stops an upload (it asks first).
- **Ask before a name that exists, and never replace one unasked.** 덮어쓰기, 둘 다 두기 (`name (2)`), 건너뛰기; a finished part is linked to its name (`os.link`), so a file that appeared meanwhile becomes `name (2)`.
- **Files go up from the file explorer only.** A drop on the chat input read as sending the files to the agent. A drop goes to the folder under the pointer; anywhere else it is refused, since the browser would open the file in place of the app.
- **One way to download each kind of thing.** A file through `/api/file-raw?download=1` (attachment, Range; phones ignore `<a download>`), from the row's and the tab's download buttons (the tab's saves first); a notebook as the page holds it; a diff or log as shown.

### PDF memos — [how each was found](docs/pitfalls/pdf-memos.md)
- **Keep PDF memos beside the file, never in it.** The next compile overwrites the PDF. `/api/notes` keeps one JSON per path, written atomically.
- **Find a passage by its words; its boxes are only a cache.** A memo keeps the quote, 40 characters on each side and its offset, is measured again whenever a page's text appears, and moves with a recompile. When the words before and after it now sit together, it was rewritten: 찾지 못함.
- **A page's text is its text items joined with nothing**, exactly `TextLayer`'s text nodes. Measure a range text node by text node: a range's own boxes include the selection helper.
- **Port pdf.js's selection helper (`endOfContent`) with the text layer,** or a drag between lines selects to the end of the page. Keep `.hiddenCanvasElement` hidden.
- **Scanned PDFs have no text; ▭ area memos are for them** and aren't re-anchored.
- **Comments written into a PDF are read from its annotations and shown, never changed (`pdfNotes`).** pdf.js draws a highlight and a sticky note's icon with the page but not what they say, and its own annotation layer isn't used here, so a reference paper an agent had annotated showed coloured lines and icons that did nothing ("annotated된거를 볼수가 없다"). A click on the mark or its icon opens the words; the list shows them under the reader's memos. A highlight and the icon beside it with the same words and author are one note; popups repeat their note and free text is already on the page.

### Voice input — [how each was found](docs/pitfalls/voice-input.md)
- **Speech is written out on this server, never by a browser service.** Web Speech sends audio to Google or Microsoft and fails in Electron. The browser records; `/api/transcribe` hands the file to a local Whisper worker.
- **Run the worker with `-I` in its own Python.** faster-whisper lives in a conda env, and `backend/`'s `config.py`/`models.py` would shadow its imports. It speaks JSON lines; library prints go to stderr.
- **Keep one worker loaded; stop it after 10 idle minutes.** Loading takes ~8 s (started while someone speaks, `/api/transcribe/warm`), a clip ~0.3 s; idle, the shared GPU gets its ~1.6 GB back.
- **The microphone needs a secure page** (`getUserMedia` is undefined on plain-HTTP LAN), and the desktop app grants audio to its own page only. Phones have no mic button: their keyboards dictate.

### Mobile / UI — [how each was found](docs/pitfalls/mobile-ui.md)
- **Style with the role tokens at the top of `index.css`; don't add a value.** 27 font sizes and 136 colours made the app read small and busy.
  - **Type:** Pretendard (`--font-sans`) everywhere but code and terminals (D2Coding). Six sizes, `--fs-xs` 12px to `--fs-xl` 22px: what is read and typed `--fs-content` 15px, names `--fs-base` 14px, secondary rows and code `--fs-sm` 13px. A phone's text fields stay at 16px.
  - **Colour:** a neutral grey page (`#242427`) under off-white text (`#e3e3e6`), ~12:1, in a frame a step darker (`--frame`, `#1c1c1f`); the greys carry no hue, and the one accent is blue. Near-white on black glared ("눈이 피로"), and the bluish near-black with a purple accent after it read as too dark and purple ("너무 어둡고 보라톤... 촌스럽다"). `terminalTheme.ts` and `index.html`'s body repeat the page's two values; the frame is the phone bar's colour (`theme-color`, the manifest). `color-scheme: dark` makes native widgets (a menu's list, checkboxes) dark too.
  - **Roles:** `--frame` for the header, sidebars and tab strips; `--bg-primary` for the work; `--bg-secondary` for what is lifted (menus, dialogs, the composer); `--bg-tertiary` for the chosen tab, row or segment; `--line*` for hairlines; `--shadow-raise`/`--shadow-pop` only on what is chosen or floats; `--st-*` for session states; `--accent` only for a surface's one primary action and focus, `--accent-text` for links and blue text; `--syn-*` for code and `--bg-code` under code set into text; `--lint-*` for problems; `--kind-*` only in a file kind's mark (`fileKinds.ts`, the same mark in the explorer, tabs and toolbars). Literal colours only in document content.
  - **Controls** have no outline. In toolbars, the header, a composer and the tab strip they are bare until pointed at (`--ghost-hover`); a button with a word elsewhere rests on a soft fill (`.btn`); the primary action is accent. Borders go on inputs and what floats.
- **The work is a sheet set into a frame; bands get no lines.** The header, sidebars and tab strips are one tone (`--frame`); each pane's content is a rounded sheet under its tab strip (`.pane-sheet`), split panes are two sheets with a gap, and a sheet's bars are separated by hairlines. Every band once had its own grey strip and 1px line and split panes a 6px grey bar, which with emoji icons and a fill + border + underline on each chosen tab read as an old browser ("ui가 전반적으로 너무 구식으로 보임 … 20년전 브라우저 느낌이야"). Phones drop the frame and fill the screen.
- **Icons are `WorkbenchIcon`'s line icons, never emoji or symbol characters.** ☰ 🔔 🎤 🗑 📜 ⬆ ✎ ↻ ⇄ ⌨ ▸ were each drawn by the OS its own way (clip art on Windows). A state's mark is a dot (working spins), and what is chosen is one fill (`--bg-tertiary`, lifted), not a fill, a border and an underline. Key names on key caps (Esc, ↑, ⏎) and a profile's own emoji are content, not icons.
- **Every kind of file gets the same one toolbar row, and nothing beside a view but its own scrollbar.** `[kind][modes][its tools] … [state]` for code, documents, LaTeX, notebooks, PDFs and pictures, built from `ToolbarControls` (bare until pointed at; a pressed one is lifted like a chosen segment). A view shown inside another (a LaTeX file's PDF) puts its controls in the host's toolbar (`toolbar`/`slot`), never a second row. A pane-wide % rail and the PDF's page rail once stood side by side there, the outer one moving the source ("navigator bar(세로)가 두개가 같이 있는등 매우 어색하다"); pages are now typed (`PageControl`) and a pane's scrollbars show (`--scroll-thumb`). Modes keep one order, the rendered view first; 나란히's line is dragged (`agentboard.doc.split.<kind>`).
- **In a pane's tab strip sessions stand first, in a group of their own, and nothing on a session's tab closes it.** Mixed in among the files with the same shape and the same ×, a session was closed by mistake ("에이전트 터미널탭과 파일의 구분이 안되니까 실수로 닫기도"), and that × hid it from the strip and the left list on every device. The group stays put while the files scroll; what can be done with a session is in its menu, in words (`SessionMenu`: ⋯ on the open tab, a right click on any). File tabs narrow (220 → 128px) before they scroll, and under 150px of room each only the open one keeps its × (`WorkspaceTabs`, `CROWDED`); the wheel button closes a file, never a session.
- **Open files are listed down the side (`OpenFiles`, over the explorer); the strip can't hold them.** Split in two, a pane's strip has room for two or three files ("탭이 많이 떠 있으면 관리가 안되"). The list has the names in the strip's order, marks what the panes show (`useInView`), puts one beside what is being read (`showBeside`), closes everything out of view but unsaved work (`closable`) and opens a closed one again (`closedFiles`, per device). No preview tab that the next file replaces: two files are read side by side ("두개를 한번에 열때도 있고"), and nothing closes by itself. The button that hides the column stands in its heading: in the explorer's own bar it was pushed under this list and taken for gone ("파일탭 숨기는 기능 어디갔냐"); hidden, the column stays so on that desktop (`agentboard.explorer.hidden`).
- **A phone has no tab strip: its row says which tab is open, and the rest is a list from below (`PhoneTabs`).** The strip had room for one tab or two, in two groups that each scrolled ("특히 모바일에서 탭 관리부분은 여전히"). One tap goes back to the tab before (a file and the conversation that named it), a swipe over the name to its neighbours, and closing the file in view goes back too. What is done with the open file (복사, 내려받기) stands on its row in the list. Nothing on a phone takes the focus for a search field by itself: that calls the keyboard up over the list.
- **Give what scrolls an opaque background of its own.** Over a see-through one, Chromium may draw a view's text again at each step on an ordinary-density screen instead of moving it (its LCD text rule). Not measured here.
- **What opens over a phone's page goes through `Slide`, and goes before the page draws what was picked (`leaveFirst`).** Panels stood there at once and vanished at once, with no way to push them back, and a tap showed nothing until the new page was drawn. `Slide` moves by `transform` and `opacity` alone, which the browser animates while the page is busy, and follows a finger. It lies under dialogs and menus (z 150; they start at 200).
- **A picked tab shows as picked at once; its page is drawn right after (`LeafPane`, `useDeferredValue`).** Code there that acts on the pick (a click in the pane, reading a pending file) uses `picked`; what is on the screen is `activeTab`.
- **Never cut a file's name at its end; that is where files differ.** A version, a date and the extension stand there, and half the names open here were longer than a tab showed, so siblings read the same ("파일 이름이 길때 ui상으로 확인이 불편한 문재"). On one line its middle goes and beginning and end stay (`CutName`, which never splits a syllable a Mac spelled in pieces). It is one text around one `…`, measured on the laid-out name: three clipped boxes side by side left a gap after the `…` and sliced letters ("중간에 검게 사라지는게 이상하다"), and the pointer resting on it shows all of it with where it is (`data-tip`, `HoverTip`: 250 ms, where the browser's `title` takes a second). Wider tabs aren't the answer: they move under the pointer as another is picked ("커서를 대면 풀네임 보이게 하는게 더 안정적 아닌가").
- **Names stand whole on more lines on a large screen only (`FileName`, 1800px); on a laptop or a phone one line each, and the whole name over it.** Rows of one, two and three lines were hard to read there ("작은화면에서는 너무 어지러워 보이는데 … 노트북이나 휴대폰에서는 파일명을 오버레이로"). The styles alone decide (`.cut-name.roomy`), so nothing listens for the window's size. A `<wbr>` breaks a line even under `white-space: pre`, so it is `display: none` where a name has one line. On one line the size shows only where the name leaves it room, and a row's buttons take room under the pointer; where names stand whole the buttons take the size's place, or the name would wrap anew. The explorer's overlay comes beside its column, covering no row below, and only for a name that is cut (`data-tip-cut`); a finger that rests on a name (400 ms) gets it above, until the next touch, and that press opens nothing.
- **Every session says what it is in the same two lines, whatever its agent: what its agent calls the work, and what it is doing (`sessionLabel`, `progressLine`).** Titles had three sources and the list said nothing of progress: eleven Antigravity sessions stood under the machine's name (tmux's own title for a pane, which agy never writes over: `clean_pane_title` drops it, `antigravity.title` reads agy's), and a shell kept the name of an agent that had left it. The second line is the opening line of what the agent said last ("모든 활성 세션 전반적으로 진행내용을 보여주는 방식에 대한 통일"), not the last request, which is often two words. No name given by hand ("직접붙인 이름은 없어도 될거 같은데"). The eye over the list puts the lines away on this device: an answer may name people while others see the screen.
- **`progress` frames are apart from the shared snapshot, and a transcript is read on from its last end (`Turns`).** An agent's words change every few seconds; in the snapshot each change would send every session again and draw the whole list.
- **The session manager attaches; it doesn't list what to attach.** Opening it or 새로고침 calls `/api/attach-all`; 숨기기 keeps a session out of sight.
- **Ending a session is one step, and an agent's conversation opens again (`ended.py`).** It took 세션 관리, 종료, a confirm and then 기록 제거, with nothing beside the session itself ("세션을 종료하고 관리하는 기능이 직관적이지 않고 이상하다"). Ending loses no conversation: the transcript stays and `claude --resume`, `codex resume` and `agy --conversation` go on from it. So 종료 is on the session's menu, the session leaves every list at once, and the notice and 종료함 offer 이어서 열기 (same folder, name and permission options). The server says what to ask about first (`asks`: working, waiting, a command left running, a plain terminal, a conversation it can't find); an agent at rest isn't asked about. Leaving the shell by hand (`exit`) ends the same way, once `is_alive` says so by name on the round after the session went missing.
- **An agent at rest may have a command running behind it; find it before ending (`ended.job`).** It looks the same as one with nothing left: one session here had run a script for six days. A direct child of the agent that is a shell with `-c`, or a job of the pane's own shell, is a command; its other children are the tool servers it keeps, which Claude Code starts again days later (of 48 sessions, only the two that ran a command were named).
- **A session was last used when someone last talked in it (`/api/session-use`), not when its output moved.** `lastActivityAt` starts anew with the server and Antigravity's screen moves by itself, so nothing looked old. The time is the transcript's last request or answer, or the session's own start if later; without a transcript, tmux's `window_activity`.
- **오래 안 쓴 세션 picks beforehand only what opens again; the rest says what it would lose.** One question covers them all, and each is asked of the server again as it is ended: one in use since, or running another command than was shown, is left.
- **Claude Code deletes a conversation 30 days after its session ends (`cleanupPeriodDays`).** While it runs it keeps the file fresh; ended, the file ages. 종료함 shows the date (`_until`).
- **Don't auto-reload from the client.** Slow mobile + reload script = infinite loop. `appUpdate` notices a deploy (the entry chunk, on WS reconnect and focus) and offers 새로고침.
- **A view that fails to draw fails in its own place (`ErrorBoundary`).** With no boundary, one throw in any view made React empty the page, and the reader saw only the page's grey ("앱이 화면이 검은화면으로"). Each pane's tab (and each kept editor) has one, the app one around it all; the error shows with 다시 그리기 / 새로고침 and goes to the server log once per page (`/api/client-error`), since this server can't run a browser to read the console.
- **Don't resize fonts asymmetrically on keyboard show/hide.** The viewport jitters and readers lose their place.
- **Don't apply every `visualViewport` resize to `--vvh`.** The keyboard slide and the Korean IME bar fire bursts; `main.tsx` settles once (120 ms) and ignores <100px wobbles while an input is focused.
- **Re-fit the terminal on session switch and font change, then restore the saved scrollTop.**
- **Don't shrink a phone's font to fit 80 columns;** it went to ~8px. Phones read a native text view at the reader's size, and a phone's input is 16px (which also stops iOS focus zoom).

### Concurrency
- **Don't `await` before reserving a session id in `spawn()`.** Two parallel spawns will collide. Reserve sync, fill async.
- **Don't reconnect the WebSocket on a tight loop.** Backoff exponentially with a cap.
- **Don't `write_text` JSON state in-place.** A SIGTERM between truncate and write leaves a half-written file; on next start the session names' reader parsed an empty/garbage file, started from `{}`, and the next save committed the wipe to disk. Atomic write (`tmp + os.replace`) + don't auto-overwrite an unparseable file (refuse it, or rename it first) — see `session_state.py`.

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
  else remote terminals silently drop to 1 s background polling after every blip.
- **Key remote `active` by the browser's `wsId`.** The agent tracks viewers per hub
  ws_id; without it, multiple browsers viewing one host collapse onto one poll slot.
- **Mirror remote progress + cap the mirror.** `AgentConn.progress` feeds late-joiner
  replay (`mirror_progress`); `MAX_SESSIONS_PER_HOST` bounds a rogue agent's memory use.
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
- **The service worker must NOT cache app assets.** `sw.js` renders push, handles
  clicks, and keeps only the document engines' content-hashed `.wasm`/`.zst` files.
  Caching anything else would serve stale JS — the app is cache-busted server-side.
- **iOS only delivers Web Push to an installed PWA.** Manifest + apple-touch-icon +
  "add to home screen" are required on iPhone; Android/desktop Chrome push in-tab.
- **`.vapid_private.pem` and `.push-subs.json` are secrets/state — gitignored.**
  The VAPID keypair is generated once on first run and must persist (regenerating
  invalidates every existing subscription).

### Briefing for an outside assistant — [how each was found](docs/pitfalls/briefing.md)
- **An outside assistant gets a briefing, not the app.** The cookie's token is the whole app: every terminal's keyboard, every file. `/api/briefing` has a key of its own (`X-Briefing-Key`, `.briefing.key`; no file = 404) and one GET; there is no route by which that key types into a session, reads a file or opens a transcript. Don't add one: an assistant that should act asks the owner.
- **It carries one request line and an answer's two ends, never the transcript.** What leaves the server is read by another model on another machine. Per session: the last request (≤200 characters), the last answer whole up to 800 or its opening and closing paragraphs, the open tool run's one line; reasoning and tool output never. `redact` masks what is shaped like a credential, as a net, not a promise.
- **It shows what the app shows.** Sessions put away (숨김, ended) are left out and counted; the order is by requests and answers, as the workspaces are, not by output moving. Only a transcript the pane's own process names (`exact_source`) is read, from its end (256 KB, then 1 MB, 4 MB, until a request is found), kept per file version; `git status` runs once per folder and is kept 30 s.
- **What it hands over goes into `_muse/` as a new file, and no agent is told to read it.** Agents follow what a workspace's files say (`CLAUDE.md`, code, a draft), and the assistant also reads mail and chat, so a file written anywhere would make an outsider's words an agent's instructions; an overwrite in a folder without git can't be undone. `/api/drop` takes one file (≤2 GB) into `<workspace>/_muse/` (made on the first file, never a link), for a workspace the app shows on this machine, named by the briefing's `path` or folder name, never by a path of the caller's. The file keeps the name the request gives it (UTF-8 or CP949, percent-encoded); a name that exists becomes `name (2)`, and the same bytes sent again land nothing new (`existed`). Nothing is replaced, removed, listed or read back. Its key (`X-Drop-Key`, `.drop.key`) is not the briefing's. The owner points an agent at the folder.

### Out of scope (intentionally removed)
- **Server-side LaTeX rendering.** Heavy, error-prone, slow. Removed in `22238eb`. Use client-side KaTeX.
- **In-app web browsing** (the server Chromium tab `◎ 웹`, the desktop app's own web tabs, and the relay that let agents drive them: `/api/browser`, `/api/desktop`, `desktop_cli`). Unused ("인앱브라우징은 안쓰는기능인데 지우는게 맞지 않나", 2026-12-12), and on this root server its Chromium could not launch at all, so every link clicked in a terminal or document opened a tab that said 실행 불가. Links now open in a new tab of the browser the app runs in (`window.open`, `noopener`); the desktop app hands them to the OS. Web tabs saved before are dropped when tabs are read (`routes_session_view.read_state`, `store` restore). `backend/browser_security.py` and `deploy/browser` stay for scripts that launch a browser (`examples/paper-collection`).
- **Playwright screenshot loops for visual verification.** User runs visual checks manually. Don't add automated UI screenshot tests — see feedback memory.

### Deployment
- **Don't `sleep` to wait for the server.** Poll `/api/health`. Failed health = exit non-zero from `deploy.sh`.
- **Don't run a plain `npm run build` to check a change.** `frontend/dist` is what the live server serves, and Vite empties it first — that ships unreleased JS and deletes the hashed chunks open tabs still lazy-load. Build to a scratch dir (`npm run build -- --outDir <tmp>`); only `deploy.sh` publishes (it stages, keeps old assets, swaps `index.html` last).
- **Hold back only the root `index.html` when publishing (`release.publish`).** Skipping every file named `index.html` left the Hangul editor's page (`rhwp-studio/index.html`) out of the first release that had it, and its iframe got 404.
- **Don't keep nested `v2/`, `v3/` folders.** Repo is now AgentBoard-only at the root. The `/root/TermHub/` directory still exists on the dev box for the legacy `.env` location, but it's not part of this repo.
- **Don't commit `*.png` debug screenshots, `server.log`, `.session-titles.json`, `node_modules/`, or `yarn.lock`.** All gitignored — keep them so.

## Environment

- `.env` load order (first-found wins, see `backend/config.py`): `<repo>/.env` (documented location) → `/workspace/.env` (legacy nested) → `/root/TermHub/.env` (legacy dev box — this box uses it). Keys: `DASHBOARD_PASSWORD`, `AGENTBOARD_PORT` (or legacy `V3_PORT`)
  - `AGENTBOARD_STATE_DIR` — where mutable state lives (`.session-activity.json`, `.push-subs.json`, `.vapid_private.pem`, `.spawn-profiles.json`, `.ended-sessions.json`); defaults to the repo root, containers point it at a volume. `AGENTBOARD_DEFAULT_CMD` — overrides `config.json`'s `defaultCommand` (Docker sets `bash`; `claude` isn't in the image).
  - Docker: `Dockerfile` (multi-stage: node build → python3.12-slim + tmux) + `docker-compose.yml` (binds `0.0.0.0` inside, port mapping is the boundary; `/workspace` mount; `agentboard-state` volume). CI (`.github/workflows/ci.yml`) builds the image and boot-smoke-tests both bare and containerized servers on every push.
  - Multi-machine / security knobs: `AGENT_TOKEN` (remote-agent secret; defaults to `AUTH_TOKEN`), `AGENTBOARD_HOST` (bind addr, default `127.0.0.1`), `AGENTBOARD_COOKIE_SECURE=1` (HTTPS-only cookie), `AGENTBOARD_ALLOW_DEFAULT_PW=1` (allow the `changeme` default — dev only; the server otherwise refuses to start)
  - Terminal knobs: `AGENTBOARD_NO_ALT_SCREEN` (default `1`) — sets tmux `alternate-screen off` globally (on spawn + recover), so full-screen apps (Claude Code, vim, less) render into the normal buffer and xterm gets real scrollback; set to `0` to restore native alt-screen behavior. Panes already inside an alt-screen are auto-unstuck by the streamer at their app's next exit (window-local override — see Pitfalls). `AGENTBOARD_HISTORY_LIMIT` (default `50000`) — tmux scrollback depth for new panes (tmux's own default 2000 fills in minutes). `AGENTBOARD_SNAPSHOT_MIN_INTERVAL` (default `0.5`) — min seconds between history-growth re-snapshots.
  - Office files: `AGENTBOARD_SOFFICE` — the LibreOffice to convert with (default: the newest `/opt/libreoffice*/program/soffice`, then `soffice` on PATH; none = the old formats .doc, .ppt, .xls can't open and an .hwp rhwp can't draw has no PDF). It runs with its own program folder as `LD_LIBRARY_PATH`, its profile and results in `~/.cache/agentboard/office/`.
  - Voice input: `AGENTBOARD_WHISPER_PYTHON` — a Python with `faster-whisper` (unset = no mic button; this box: `/opt/conda/envs/env_pytorch/bin/python`, set in `/root/TermHub/.env`), `AGENTBOARD_WHISPER_MODEL` (default `large-v3-turbo`), `AGENTBOARD_WHISPER_LANGUAGE` (default `ko`; empty = detect).
  - Briefing: `.briefing.key` in `AGENTBOARD_STATE_DIR` (0600, git-ignored) — the key an outside assistant sends as `X-Briefing-Key`; `.drop.key` beside it — the key it hands files over with (`X-Drop-Key`). Each at least 32 characters, read on each request. No file = that route answers 404. A new key: write a new value in the file; nothing restarts.
- nginx config: `/etc/nginx/gateway.d/port_12019.conf` → proxy to `:3002` (backend binds loopback only; nginx is the sole ingress)
- Python venv: `backend/.venv` (Python 3.12 via conda)
- Node: system node with npm
- Process manager: supervisord (`agentboard` program); `deploy.sh` restarts it with `supervisorctl` and stops if it isn't running

## API Reference

### REST
- `POST /api/login` — `{pw}` → cookie
- `GET  /api/workers` — session list (local sessions only; remote arrive via WS mirror)
- `GET  /api/hosts` — machines available for spawn (`local` + connected agents)
- `POST /api/spawn` — `{cwd, cmd, host}` (host defaults to `local`)
- `POST /api/kill` — `{id, sure}` (id may be `host:localId` for a remote session) → `{ok, ended: {id, title} | null}`: the session leaves the app, `ended` its record in the list below; with `sure: false` it may answer `{asks: [working|waiting|job|terminal|lost], job}` instead and leave it running (`job`: the command still running in it)
- `GET  /api/session-use` — `{sessions: {id: {usedAt, asks, job}}}`: when each local session was last talked to and what ending it would cost
- `GET  /api/ended` — `{sessions: [{id, title, cwd, agent, endedAt, until}]}`: ended sessions whose conversation can be opened again, newest first (`until`: when Claude Code will have deleted it, null for the others); `POST /api/ended/open` — `{id}` → `{ok, id}` (the new session, or the one that already has the conversation), 409 with the reason
- `POST /api/remove` — `{id}` (a session that already ended)
- `POST /api/attach-all` — attach every local tmux session the app doesn't show → `{attached, skipped, live}`
- `POST /api/input` — `{id, text}`
- `POST /api/key` — `{id, key}`
- `GET  /api/browse?path=` — directory listing
- `GET  /api/files?path=` — file listing with metadata
- `GET  /api/file?path=` — `{content, encoding, version, signature}`, or `{binary: true, content: ''}` for bytes that aren't text (`textfile.py`); 413 over 10 MB
- `GET  /api/office-preview?path=` — for a file its editor can't open: an Excel book's sheets (.xlsx; .xls/.ods through LibreOffice), or a .docx/.pptx/.hwpx file's text: `{kind: sheets|blocks|slides, …}` (415 for other formats)
- `GET  /api/office-convert?path=` — an old format (.doc/.odt/.rtf, .ppt/.odp, .xls/.ods) as the OOXML file LibreOffice makes of it, for the editors to show read-only (`X-File-Signature`: the source's version)
- `GET  /api/office-pdf?path=&check=` — a Word, PowerPoint, OpenDocument or .hwp file as LibreOffice prints it (the app asks for an .hwp rhwp can't draw) (`X-File-Signature`: the source's version); `check=1` converts and answers `{ok}` or 422 `{error}`
- `POST /api/format` — `{path, content}` → `{content}` laid out by `ruff format`, or `{error}`
- `GET  /api/preview-base?path=` — `{prefix, dir, root}`: the signed address of an HTML page's project files
- `GET  /api/preview/{token}/{path}` — a file of that project (no cookie; the token grants it)
- `GET  /api/tex-project?path=` — `{root, pdf, exists, synctex: ok|missing|stale|edited, wrapped}`: a LaTeX file's main file (`% !TEX root`, its own `\documentclass`, or a main file beside it or one folder up that reads it, `\input`/`\include`) and the PDF beside the main file; without a current map, `wrapped` says whether compiling here writes one (`tools/synctex/install.sh --check`)
- `GET  /api/synctex/edit?pdf=&page=&x=&y=` — a point of a PDF page (points from its top left) → `{file, line}`; `GET  /api/synctex/view?pdf=&file=&line=` → `{boxes: [{page, h, v, W, H}]}`. Answers carry `changed` (the line was reworded since); both 409 `{error: missing|stale|edited|new|removed|outside|none}` rather than guess
- `POST /api/lint` — `{path, content}` → `{available, findings: [{row, col, endRow, endCol, code, message, severity, fix?}]}`: ruff on `content` read as the file at `path` (rows and character columns from 1; `fix` only when ruff calls it safe)
- `POST /api/tex-log` — `{path, content}` → `{state: ok|missing|edited, issues: [{line, severity, message, token}]}`: what the last compile of the file's document reported about it, on the lines of `content`; a line rewritten since is left out
- `GET  /api/git/diff?path=` — `{isRepo, diff, truncated, files}`: the folder's uncommitted changes against HEAD (`--relative`), new files included (50, 200 KB each)
- `GET  /api/quarto-freeze?path= — `{markdown, folder, results}`: the outputs a Quarto document's last run saved
- `GET  /api/file-stat?path=` — `{signature, size, modified}` (signature: mtime:size:inode) — cheap change poll for every open file
- `GET  /api/file-raw?path=&download=` — a file's bytes; `download=1` saves it under its name (attachment, size, Range); otherwise `X-File-Signature` names the version sent (as `/api/file-stat` does), and a browser may keep the bytes and ask with `If-None-Match` (304)
- `POST /api/upload?dir=&name=&upload=&offset=&size=&exists=ask|replace|keep` — one piece of an upload (body = the bytes from `offset`) → `{offset}` until the last, then `{path, name}`; 409 `{exists}` or `{offset}` (where the part really ends); without `upload` the body is the whole file. `DELETE /api/upload?dir=&upload=` drops a canceled upload's part
- `POST /api/file` — `{path, content, expectedVersion, encoding}` write file, in its own encoding (`utf-8`, `utf-16`, `cp949`) → `{ok, version, signature}` (`signature`: as `/api/file-stat` names the file just written, so the tab doesn't read its own save back)
- `POST /api/file-bytes?path=&expected=&backup=` — body = an edited .hwp/.hwpx/.docx/.xlsx/.xlsm/.pptx's bytes → `{ok, signature, backup}`: written only over the version `expected` names (409 `{signature}`) and only in the format the name says (422); `backup=1` first copies the file to `~/.cache/agentboard/office/backup/`
- `GET  /api/push/key` — VAPID public key (applicationServerKey)
- `POST /api/push/subscribe` — `{endpoint, keys, expirationTime}` store a browser push subscription
- `POST /api/push/unsubscribe` — `{endpoint}`
- `GET  /api/capture?id=` — full scrollback of a local session as plain text (for "전체 로그"; remote returns an error)
- `GET  /api/conversations/{id}?before=&after=&source=&limit=` — the session's transcript: the latest page, an older page (`before`), or what was appended since a page's `end` (`after`); `PUT` chooses one by hand when none is found
- `GET  /api/conversations/{id}/tool?at=&tool=&source=` — one tool run's input and output
- `POST /api/conversations/{id}/files` — `{names, near}` (≤400 each) → `{files: {name: {paths, folder, cut}}}`: which names an agent's words use are files or folders here (`near`: files its tools touched, which settle a name several share); `cut` when there are more than the 20 given, and a name that isn't here is left out
- `GET|POST /api/session-view` — shared tabs: `visibility`/`order` (sessions), `tab-open`/`tab-close`/`tab-order`/`tab-select`/`tab-seed`, `workspace-add`/`-hide`/`-restore`/`-order`/`-seed`
- `GET  /api/briefing?workspace=&hours=` — header `X-Briefing-Key` (not the cookie; 404 without a key file, 401 on a wrong key) → `{generated_at, counts: {sessions, working, waiting, unread}, hidden, sessions: [{id, workspace, path, host, task, agent, state: working|waiting|idle|ended|offline, unread, last_request, last_request_at, last_reply, last_reply_at, pending_tool, changed_files, active_at, minutes_ago}]}`, most recent first, times in UTC; `workspace` keeps folders whose path has it, `hours` what moved within them or is working, waiting or unread
- `POST /api/drop?workspace=&name=` — header `X-Drop-Key` (404 without a key file, 401 on a wrong key), body = the file's bytes (≤2 GB, in one request) → `{ok, name, path, size, existed}`: the file as a new one in `<workspace>/_muse/` (`name (2)` beside one of that name with other bytes; `existed` when those bytes are already there under it); `workspace` is a briefing `path` or folder name (404 if the app doesn't show it here, 409 if two folders have the name), `name` a file name only (400), 507 when the folder holds 500 files
- `GET  /api/health` — readiness probe (used by `deploy.sh`)
- `POST /api/client-error` — `{where, message, stack}`: a view that failed to draw in a page (its error boundary caught it), written to the server log
- `GET  /api/transcribe` — `{available}`: whether this server has voice input; `POST /api/transcribe/warm` — load the model while someone speaks; `POST /api/transcribe` — raw audio body (≤25 MiB) → `{text}`

### WebSocket (`/ws`)
- Client → server: `resize`, `active`, `resync`, `viewport`, `viewport-release`, `screen-only` (`{id, on}`: this page shows only the screen's bottom, so snapshots reach it cut to the screen rows), `session-sync` (`{viewRevision}`), `desktop-width`, `key`, `terminal-input`, `input`
- Server → client: `spawned`, `snapshot`, `screen`, `stream`, `status`, `removed`, `cwd`, `aiState`, `info`, `progress` (`{progress: {id: {request, said, doing, at}}}`) (remote msgs also carry `host`/`hostLabel`)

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
