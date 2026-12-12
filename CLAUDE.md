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
  - `InputCard.tsx` — input textarea + quick keys (a desktop folds them behind the keyboard button, remembered in `agentboard.input.keys`; phones always show them), and the mic button on desktop (`voiceInput.ts`: records, sends to `/api/transcribe`, puts the words at the caret)
- `components/Sidebar/` — session list with filter, mobile overlay
- `components/Viewer/` — split layout, code editor, file content, PDF, Jupyter notebook (runs cells; markdown cells edit where they are rendered), resizer
  - `DocSurface.tsx` — every text file tab (code, LaTeX, HTML, Markdown/Quarto): one toolbar (the file's kind mark, 보기 / 편집 / 나란히 / 원본, ↶, save state), one disk banner; a format only supplies its rendered view through `DocEdit`. Notebooks reuse its toolbar pieces and modes
  - `ToolbarControls.tsx` — what every file's toolbar is made of (icon tools, zoom, a typed page), used by documents, PDFs and pictures; icons are `WorkbenchIcon`'s (`components/WorkbenchIcon.tsx`, every control's icon in the app)
  - `docSync.ts` — the one save policy: autosave (1 s after typing, at once on a committed edit), disk follow via `/api/file-stat`, conflict handling; `useFileChanges` reloads PDFs/images
  - `HtmlPreview.tsx` — HTML rendered view (sandboxed iframe, click-to-edit text); `htmlSource.ts` — parse5 source mapping for preview edits (lazy chunk); `htmlPreviewRuntime.ts` — the script injected into the iframe
  - `TexPdf.tsx` — a LaTeX file's rendered view: the PDF made from its document (`/api/tex-project`), a click on either side showing the other through SyncTeX (`/api/synctex/*`); `TexOutline.tsx` + `texOutline.ts` — the source's outline beside it (sections, abstract, appendix, references, `\input`s, and figures/tables by caption)
  - `MarkdownPreview.tsx` — Markdown/Quarto rendered view: click a paragraph, heading or list item to edit its text where it is rendered (other blocks and 원문 open the block's own markdown); `markdownBlocks.ts` — block → source-range map, Quarto rendering (front matter, callouts, columns, cells, includes, saved outputs) and block edits; `quartoSources.ts` — loads a Quarto document's includes and last run; `markdownEnhance.ts` — code colours and Mermaid diagrams; `markdownInline.ts` — a block's inline pieces (text / formatting / atoms) and their source, for editing it rendered
- `components/SpawnModal/` — new-session dialog
- `fileKinds.ts` + `components/KindMark.tsx` — what kind a file is (TEX, PDF, MD …, one colour per family), marked the same in the explorer, tabs and toolbars
- `components/FilePanel.tsx` — file browser; the one place files go up (upload in its header or on a folder's row, or dropped on a folder) and the row's download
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

## Pitfalls — don't repeat these

> Each entry comes from an actual bug or scope decision. Read before "improving" the relevant area.
> Here each is a rule and its reason. How it was found (the incident, the user's words, what was
> measured) is in `docs/pitfalls/<area>.md`: a new pitfall gets both, the rule here and the story there.

### Terminal / rendering — [how each was found](docs/pitfalls/terminal.md)
- **Don't apply snapshots incrementally.** Stacks the scrollback every switch. Build the full payload, write once.
- **Don't pipe raw `pipe-pane` output to xterm.** Escape sequences shred the scrollback; we poll `capture-pane` instead.
- **Re-snapshot when scrollback grew between polls; a `screen` frame can't carry it.** A fast burst (`cat largefile`) scrolls lines off before the next poll, and appending duplicates lines and misplaces the cursor. An atomic snapshot is the only correct option (`_poll_active`).
- **Don't use `#{history_size}` as the growth signal.** At the history cap tmux trims in batches, so the size can shrink while lines arrive. Compare the last 5 scrollback lines (`capture-pane -S -5 -E -1`).
- **Throttle growth snapshots.** A streaming session would send a 2000-line snapshot every 80 ms poll. `SNAPSHOT_MIN_INTERVAL` (0.5 s) gates them; keep the growth baseline while throttled so the growth is retried, not lost.
- **Don't apply a snapshot while the reader is scrolled up.** It erases the buffer and pins to the bottom. `TerminalManager` keeps the latest one and applies it once the view is back at the bottom.
- **`alternate-screen off` also blocks the exit sequence, so a pane already inside gets stuck.** Restarting the app doesn't help. While a pane reports alt-screen, the streamer grants a window-local `alternate-screen on` and removes it once the app leaves (`_update_info`, `tmux.allow_alt_screen_exit`).
- **A `.bashrc` `cd` overrides a `bash` session's spawn folder; it isn't tmux.** This box's `/root/.bashrc` guards its `cd` with `[ "$PWD" = "$HOME" ]` (machine config).
- **Keep Ctrl/⌘+B out of the terminal (`isSidebarKey`).** It toggles the sidebar, and Claude Code 2.1.322+ binds it to sending the conversation to the background. ← at Claude Code's prompt opens its agents list (its own `leftArrowOpensAgents`); Esc returns.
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
- **Check liveness with one `list-sessions`, not a `has-session` per session.** An empty set means the server is down.

### Conversation view (대화) and the terminal's bottom — [how each was found](docs/pitfalls/conversation.md)
- **An agent's text comes from its transcript; the terminal can't give paragraphs back.** Claude Code ends every row with a newline (tmux marked 0–1 of ~3000 rows soft-wrapped), so any re-wrap is a guess ("여기저기서 깨진다"). Agent sessions open on 대화; one whose transcript isn't found falls back to the terminal.
- **터미널 lasts while its session is in view; never remember it.** Kept per device (`agentboard.output.view`), one click opened every agent session on the terminal and looked like an undone update.
- **Find the transcript through Claude Code's per-process registry, never the newest file.** `task_titles.exact_source` reads `~/.claude/sessions/<pid>.json` and checks the process start time (27 of 31 live sessions; open descriptors matched 4).
- **Of two agents under one shell, show the pane's foreground job.** A hand-picked conversation never follows `/clear`. `task_titles.foreground` keeps the agents in the shell's foreground process group (`tpgid`, through a `screen_guard` relay).
- **Bind `agy` by its presence lock, never an open conversation file.** After `/clear` it keeps the old file open but moves `presence/<id>.lock`. A step is written again while it runs (status 2, 8; 3, 6, 7 are final), so `end` is the first step that may still change (`antigravity.py`).
- **Read a transcript from where the last read ended (`?after=<end>`).** The first version scanned 3.6 GB of transcripts and parsed 4 MB per viewer every 3 s.
- **A page carries messages and one-line tool runs only.** Conversation text is ~1.5% of a transcript. A run's input and output load when it is opened (`/tool`); reasoning is never shown.
- **What exists only on the terminal stays live under the conversation (`terminalTail`).** Status line, input box and questions; numbered choices become buttons. Lines hanging under a status line (agy's `└ …`, Claude's `⎿ Tip`) belong to it.
- **The conversation takes the keyboard as the terminal does.** A click (not a selection or a control) focuses a hidden field in `TerminalTail`, and keys go as `terminal-input` bytes (`keyInput`). Send text once the IME commits it and never empty the field mid-composition (`typing`). Phones keep the input card.
- **Hold the conversation at its bottom until the reader scrolls up.** The strip, code colours and diagrams change heights after a page lands; a ResizeObserver keeps a view that was at the bottom there.
- **Lay the conversation out like a document: left-aligned, text at `--measure`.** A centred column floated apart from the toolbar and input. Tool runs (4× the messages) are muted; colour marks only one running or failed.
- **The strip needs screens, not history.** The page sends `screen-only` and gets snapshots cut to the screen rows (220–330 KB → ~5 KB); `ws.ts` sends it again before `active` on a reconnect.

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
- **A clicked tab gives its page the keyboard; the tab bar keeps ← → Home End.** `HtmlPreview.takeKeys` focuses the iframe on load and on a mouse click of its tab, so → changes slides, not tabs; a tab reached by keyboard keeps the keys.
- **Parse the file behind the same head the iframe sees (`SHAPE + file`).** Alone, its ordinals name elements the iframe doesn't have.
- **Don't reload the preview for preview edits.** A reload sends a deck back to slide 1. Edits are answered with patches; reload only when the rest would parse differently or the iframe is stale. Disk changes do reload, with scroll and hash restored.
- **A previewed page loads its project's files through a signed address, not the cookie.** The sandboxed iframe gets no cookie. `/api/preview-base` issues `/api/preview/<token>/` for the project (read-only, a day, dot-files refused, `CSP: sandbox`); the page's CSP allows that prefix and common CDNs only. With a `<base>`, the runtime moves same-page fragments itself.
- **Keep the injected runtime (`previewRuntime.toString()`) self-contained.** No imports or module-scope references, nothing that reads `</script`; messages carry a per-load token.
- **The runtime absorbs `history.pushState`/`replaceState`.** A srcdoc page can't change its URL; the SecurityError stopped decks at startup. It keeps the fragment for a reload.
- **Edit mode claims a click only for text it would edit.** Controls (buttons, fields, `summary`, ARIA roles, block links) and symbol-only text stay the page's.
- **Use `contenteditable="plaintext-only"` and swallow page events while editing.** Rich mode inserts spans and `<div>`s; deck handlers turn arrows and Space into slide changes. Enter checks `isComposing`.
- **One surface, one save policy; don't give a format its own.** Per-format toolbars and save rules left nobody able to predict saving. `DocSurface` owns modes, undo, save state and the banner; `docSync` owns saving and disk follow; a format adds a view that edits through `DocEdit.apply` and pauses with `setPaused`.
- **원문 means the part being edited, in its source**, everywhere: a markdown block's markdown, an HTML element's range in 나란히 (`DocEdit.showSource`), a notebook cell's markdown.
- **Editing is a mode, not a switch on top of the preview.** 보기 never edits on a click, 편집 edits where it is rendered, 나란히 adds the source, 원본 is the source; notebooks have 보기 / 편집 / 원본 ("모드를 구분하던지 해"). `useDocMode` remembers each kind's mode.
- **Every save goes through `store.saveTab`.** It chains writes per tab, so no two carry the same `expectedVersion`; a closing dirty tab saves instead of asking.
- **When the tab and an agent both changed a file, merge; ask only when they changed the same lines.** A reader's save once put back a TOC line an agent had just fixed. `docSync.rebase` merges by lines (`merge3`) against the tab's `disk`; autosave writes the result and drops undo steps that predate the agent's write.
- **A conflict stops autosave until the reader picks a version.** Same lines, an insert next to the other's change, or a diff over 2000 edits. Retrying would 409 every second; saving unchecked would erase the agent's write.
- **Poll `/api/file-stat`, not `/api/file`.** Every open file checks once a second. PDFs and images reload once the signature holds still for a tick, or a PDF being written loads half-finished.
- **A document's 새로고침 reads the file from disk first (`DocEdit.reread`).** Polls time out after 10 s (`quietJson`). For Markdown/Quarto it also reads includes and saved outputs again and gives pictures a new address (`_r`).
- **Check a PDF the page kept against the disk when it is shown again.** `pdfCache` kept parsed PDFs across tab switches, so a paper recompiled while away came back old. `/api/file-raw` names the version it sent (`X-File-Signature`) and `useFileChanges(path, shown)` compares the disk with what is on screen. The browser cache was never the cause (the gateway sends `no-store`).
- **A LaTeX source is prose, not code.** The code look (13px D2Coding, full width, One Dark) made papers unpleasant to edit. `CodeEditor prose`: Pretendard 15px (`agentboard.cmFont.prose`), a 50em column, muted commands, `\section` lines as headings. 글꼴 picks Literata, Source Serif 4 or Atkinson Hyperlegible Next (Latin only, versioned `fonts/`, fetched when picked), and the editor measures again once a face loads. `.sty`/`.cls`/`.bib` stay code.
- **A LaTeX file travels with its PDF; a click on either side marks the other through SyncTeX, never a guess.** A `.tex` tab opens on 나란히 (PDF / 나란히 / 원본) with the PDF beside its main file (`% !TEX root`, or a main file beside it or one folder up that `\input`s it). Both marks stay, in one colour, until the next link; a source line's stacked boxes merge into one soft block ("pdf 하이라이팅이 너무 지저분"). Matching words was removed: a match placed by its neighbours was right half the time ("로버스트하지 않으면 적용하면 안된다").
- **Compiles write a map only through the wrapper, which is machine config (`tools/synctex`).** pdflatex, xelatex, lualatex and latex in `/usr/local/bin` add `-synctex=1`. `install.sh --check` says whether new sessions compile through it; `deploy.sh` runs it, and the PDF pane says when recompiling wouldn't help (`wrapped`). A map counts only when written within 10 s of the PDF; a compile by absolute path, on another PC or in its own service (Aldine) has none.
- **Follow the compiled lines into the edited source; don't refuse every edit.** Saving right after a compile is normal ("위치 연동 안되는데?"). The wrapper copies the `.tex` files the map names (`~/.cache/agentboard/synctex/<sha1 of the map's path>/`), and a line diff carries the map's lines to the source: an unchanged line exactly, a same-size rewrite flagged, a line written since `new`. Without a copy, an edited source is refused.
- **목차 lists what the source's own commands mark and leaves out what TeX doesn't read** (comments, `\iffalse`, before `\begin{document}`).
- **Number a rendered document's lines from its blocks, where they are laid out (`placeLines`).** Pictures, zoom and width move blocks, so numbers computed from the source drift. The margin sits outside the zoom; 줄번호 hides it (`agentboard.md.lines`).
- **Esc keeps the text in every inline editor; only 취소 drops it.** With autosave, Esc-as-cancel was the one way to lose typing.
- **Notebook autosave must not be an operation (`autosaveNotebook`).** An operation makes the cells read-only and eats keystrokes. It skips running cells; a disk change loads by itself only with no unsaved work and no kernel.
- **A notebook markdown cell is a `MarkdownPreview` with its own `DocEdit`; don't give cells another editor.** `NotebookView.cellDoc` finds the cell by `id` and autosaves at once; ↶ is per cell and refuses when an agent changed the cell since. Cells are read-only during a run.
- **Map markdown blocks to source ranges (`data-mb`); a container whose lines don't map stays read-only** rather than guessing.
- **Never write rendered text back as markdown; it has lost the `**`, `$…$` and `[@key]`.** `markdownInline` lexes the block into text pieces, formatting wraps and atoms, which must render back to the text on screen; anything else opens as markdown. `inlineModel` refuses a block that wouldn't read back byte-identical.
- **Write nested lines back with the source's own prefixes (`MdBlock.prefixes`).** `>>` quotes, lazy lines and code indentation would otherwise change on every save.
- **Don't re-render the document under an open block editor.** `MarkdownPreview` freezes what it shows and holds disk loads through `DocEdit.setPaused`.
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

### Voice input — [how each was found](docs/pitfalls/voice-input.md)
- **Speech is written out on this server, never by a browser service.** Web Speech sends audio to Google or Microsoft and fails in Electron. The browser records; `/api/transcribe` hands the file to a local Whisper worker.
- **Run the worker with `-I` in its own Python.** faster-whisper lives in a conda env, and `backend/`'s `config.py`/`models.py` would shadow its imports. It speaks JSON lines; library prints go to stderr.
- **Keep one worker loaded; stop it after 10 idle minutes.** Loading takes ~8 s (started while someone speaks, `/api/transcribe/warm`), a clip ~0.3 s; idle, the shared GPU gets its ~1.6 GB back.
- **The microphone needs a secure page** (`getUserMedia` is undefined on plain-HTTP LAN), and the desktop app grants audio to its own page only. Phones have no mic button: their keyboards dictate.

### Mobile / UI — [how each was found](docs/pitfalls/mobile-ui.md)
- **Style with the role tokens at the top of `index.css`; don't add a value.** 27 font sizes and 136 colours made the app read small and busy.
  - **Type:** Pretendard (`--font-sans`) everywhere but code and terminals (D2Coding). Six sizes, `--fs-xs` 12px to `--fs-xl` 22px: what is read and typed `--fs-content` 15px, names `--fs-base` 14px, secondary rows and code `--fs-sm` 13px. A phone's text fields stay at 16px.
  - **Colour:** a dark grey page (`#1b1c20`) under off-white text (`#d5d7dd`), ~12:1; near-white on black glared ("눈이 피로"). `TerminalManager`, `MobileTerminalView` and `index.html`'s body repeat these two values; the frame (`--frame`, `#17181c`) is the phone bar's colour (`theme-color`, the manifest). `color-scheme: dark` makes native widgets (a menu's list, checkboxes) dark too.
  - **Roles:** `--frame` for the header, sidebars and tab strips; `--bg-primary` for the work; `--bg-secondary` for what is lifted (menus, dialogs, the composer); `--bg-tertiary` for the chosen tab, row or segment; `--line*` for hairlines; `--shadow-raise`/`--shadow-pop` only on what is chosen or floats; `--st-*` for session states; `--accent` only for a surface's one primary action, links and focus; `--kind-*` only in a file kind's mark (`fileKinds.ts`, the same mark in the explorer, tabs and toolbars). Literal colours only in document content.
  - **Controls** have no outline. In toolbars, the header, a composer and the tab strip they are bare until pointed at (`--ghost-hover`); a button with a word elsewhere rests on a soft fill (`.btn`); the primary action is accent. Borders go on inputs and what floats.
- **The work is a sheet set into a frame; bands get no lines.** The header, sidebars and tab strips are one tone (`--frame`); each pane's content is a rounded sheet under its tab strip (`.pane-sheet`), split panes are two sheets with a gap, and a sheet's bars are separated by hairlines. Every band once had its own grey strip and 1px line and split panes a 6px grey bar, which with emoji icons and a fill + border + underline on each chosen tab read as an old browser ("ui가 전반적으로 너무 구식으로 보임 … 20년전 브라우저 느낌이야"). Phones drop the frame and fill the screen.
- **Icons are `WorkbenchIcon`'s line icons, never emoji or symbol characters.** ☰ 🔔 🎤 🗑 📜 ⬆ ✎ ↻ ⇄ ⌨ ▸ were each drawn by the OS its own way (clip art on Windows). A state's mark is a dot (working spins), and what is chosen is one fill (`--bg-tertiary`, lifted), not a fill, a border and an underline. Key names on key caps (Esc, ↑, ⏎) and a profile's own emoji are content, not icons.
- **Every kind of file gets the same one toolbar row, and nothing beside a view but its own scrollbar.** `[kind][modes][its tools] … [state]` for code, documents, LaTeX, notebooks, PDFs and pictures, built from `ToolbarControls` (bare until pointed at; a pressed one is lifted like a chosen segment). A view shown inside another (a LaTeX file's PDF) puts its controls in the host's toolbar (`toolbar`/`slot`), never a second row. A pane-wide % rail and the PDF's page rail once stood side by side there, the outer one moving the source ("navigator bar(세로)가 두개가 같이 있는등 매우 어색하다"); pages are now typed (`PageControl`) and a pane's scrollbars show (`--scroll-thumb`). Modes keep one order, the rendered view first; 나란히's line is dragged (`agentboard.doc.split.<kind>`).
- **The session manager attaches; it doesn't list what to attach.** Opening it or 새로고침 calls `/api/attach-all`; 숨김 keeps a session out of sight.
- **Don't auto-reload from the client.** Slow mobile + reload script = infinite loop. `appUpdate` notices a deploy (the entry chunk, on WS reconnect and focus) and offers 새로고침.
- **Don't resize fonts asymmetrically on keyboard show/hide.** The viewport jitters and readers lose their place.
- **Don't apply every `visualViewport` resize to `--vvh`.** The keyboard slide and the Korean IME bar fire bursts; `main.tsx` settles once (120 ms) and ignores <100px wobbles while an input is focused.
- **Re-fit the terminal on session switch and font change, then restore the saved scrollTop.**
- **Don't shrink a phone's font to fit 80 columns;** it went to ~8px. Phones read a native text view at the reader's size, and a phone's input is 16px (which also stops iOS focus zoom).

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
- **In-app web browsing** (the server Chromium tab `◎ 웹`, the desktop app's own web tabs, and the relay that let agents drive them: `/api/browser`, `/api/desktop`, `desktop_cli`). Unused ("인앱브라우징은 안쓰는기능인데 지우는게 맞지 않나", 2026-12-12), and on this root server its Chromium could not launch at all, so every link clicked in a terminal or document opened a tab that said 실행 불가. Links now open in a new tab of the browser the app runs in (`window.open`, `noopener`); the desktop app hands them to the OS. Web tabs saved before are dropped when tabs are read (`routes_session_view.read_state`, `store` restore). `backend/browser_security.py` and `deploy/browser` stay for scripts that launch a browser (`examples/paper-collection`).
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
  - Voice input: `AGENTBOARD_WHISPER_PYTHON` — a Python with `faster-whisper` (unset = no mic button; this box: `/opt/conda/envs/env_pytorch/bin/python`, set in `/root/TermHub/.env`), `AGENTBOARD_WHISPER_MODEL` (default `large-v3-turbo`), `AGENTBOARD_WHISPER_LANGUAGE` (default `ko`; empty = detect).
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
- `GET  /api/tex-project?path=` — `{root, pdf, exists, synctex: ok|missing|stale|edited, wrapped}`: a LaTeX file's main file (`% !TEX root`, its own `\documentclass`, or a main file beside it or one folder up that reads it, `\input`/`\include`) and the PDF beside the main file; without a current map, `wrapped` says whether compiling here writes one (`tools/synctex/install.sh --check`)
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
