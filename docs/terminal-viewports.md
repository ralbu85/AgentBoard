# Terminal source grid and device viewports

A tmux pane has one cursor-addressed character grid. Replaying raw ANSI cursor
updates into a differently sized client corrupts its layout. A desktop pane
about as wide as the session keeps that grid. Mobile and narrower desktop panes
instead wrap complete captured frames to their own width and remap the cursor.
They preserve content and color, allowing different line and table layouts.

A session's width is set once, when it starts, and never changes while it runs.
It is the width of the desktop window in use, or, before any desktop has
reported one, the width of the newest session. Sessions attached from outside
AgentBoard keep their own size.

The width never changes because every resize damages the session's history
beyond repair. Claude Code clears the screen and draws the end of the
conversation again from its top, so the rows above keep a cut-off old copy.
tmux re-wraps every row wider than the new width. Claude Code's erase then
miscounts those rows, overwriting some and cutting others short. In the live
sessions captured on 2026-11-12, every table that came out broken in history was
in a session that had been resized. Earlier policies resized less often: a
shared width that followed the window in use, split panes fitting their own
width while shown, and a 10% margin. Each one still broke tables.

Each viewer fits the session's width instead:

- **Desktop pane within 10% of the session's width:** the grid is scaled.
- **Wider desktop pane:** the grid keeps a margin.
- **Narrower desktop pane, split pane or grid tile:** the output is re-wrapped to
  the pane's own width, as on a phone (below), with tables laid out again and
  their columns kept side by side while they have room. Each update writes the
  rows again from the first one that changed. A change above the visible rows
  rewrites the buffer, and waits while the reader is scrolled up.

Desktop font size and browser zoom change only how many columns a pane holds.

History damaged by resizes before this rule keeps its damage. On the desktop's
grid, a box-drawn table in history that a narrower width broke is joined back
where tmux marked its rows soft-wrapped, and drawn again at the current width.
Prose, pipe tables (usually source text there) and the source screen keep their
rows. The soft-wrap check accepts two things a reflow leaves behind: a wide glyph
moved off the last column with no padding cell, and an empty continuation row
that `-J` folds away. Either one used to drop the whole frame's wrap metadata.

Two more repairs apply to the desktop's history, narrow panes and phones. The
row above the redraw keeps its wrap mark, so the first redrawn table row is
joined to the old copy (on one row once a wider reflow joins them). It is split
off where a row with the next row's indent and column widths starts. After
widening, Claude Code writes its first redrawn table rows broken where the old
width ended, with the second piece indented and no wrap mark. Such a pair is
joined only when the result has the column widths of a neighbouring row.

A viewport request only registers the viewer, so the session's frames are
routed to it; desktop window input marks the window that sets the width of new
sessions. A window left open elsewhere renews its lease but never claims.

Viewport requests are debounced and renewed every five seconds. A viewer is
released when a terminal unmounts, its browser tab becomes hidden, or its socket
disconnects. A 15-second lease also releases abandoned clients.

Mobile viewers never resize the source. They retain their native font size and
calculate local columns from the available phone width. Captured rows wrap to
those columns using the same Unicode 11 cell widths as xterm; ANSI colors and
the cursor position are retained. Wrapping prefers whitespace between words and
Korean eojeol, and keeps combining marks and emoji sequences together. Only
tokens wider than the available row need character wrapping. Explicit newlines
and source indentation stay intact. Long text/code rows can span multiple mobile lines. Wide boxed and Markdown
tables are projected into narrower columns with wrapping inside each cell.
Tables with more than five columns, or too little room for usable cell widths,
use vertically stacked records. Short names/statuses get width before prose.
Fitting tables retain their original layout. Shell pipes and unverified box art
are not inferred as tables; a visible editing cursor inside a table keeps its
original character mapping. There is no horizontal scrolling or automatic font shrinking. A+/A−
change the actual mobile font size; mobile and desktop preferences are separate.

Each client caches unmodified source snapshots/screens. Rotation and mobile
font changes reflow this source again, never already-wrapped output. Live screen
updates replace the original source rows before reflow; if wrapping changes the
screen height, the client rebuilds with the original history so stale screen
rows do not become history. Trailing unused source padding is omitted on mobile,
but content and the cursor row are kept. A desktop pane at least 90% of the
session's width shows the source grid, except for history tables a narrower
width broke (above).
Table projection uses the complete cached history plus the latest source screen,
so a table spanning that boundary keeps consistent column widths. Projection
never replaces the cached source. Phone text uses a single native scroll surface. Enter in the mobile input card
inserts a newline; Send submits. Desktop retains Enter-to-send and Shift+Enter
for a newline. The ambiguous mobile Enter quick key and range-copy button were
removed.

On touch devices the terminal output is a normal text document, not a relocated
xterm viewport. The browser owns vertical touch scrolling, momentum, direction
changes and text selection (long press and native Copy handles/menu). Swipes do
not send keys to the shared PTY; alternate-screen history remains reachable via
the explicit PgUp/PgDn controls. Desktop still uses xterm's renderer and input.
ANSI styling is applied using text nodes and allowlisted CSS properties; terminal
content is never interpreted as HTML. There is one scroll surface, no synthetic
inertia and no horizontal panning. Phone fonts stay at the configured size.

Each native row retains its DOM nodes while unchanged. Stable history is cached;
live updates reflow only a source tail, retaining whole table/box blocks and
verified wrap chains across the history/screen boundary. Snapshots and width
changes rebuild from raw captures. A text anchor preserves reading position when
a geometry snapshot shifts preceding rows. Normal live updates and snapshots
are deferred while reading history. No asynchronous terminal write callback can
move the native viewport after a swipe has begun.

Output and geometry updates pause from the initial press until native selection
ends. Only the newest snapshot and subsequent screen are retained with their grid
versions. Clearing selection resumes output; unmounting clears the old selection.
This pauses the local document only. Font/width changes wait until selection ends.
Long status dividers and recognized CLI footers lose only decorative width and
alignment padding; single-column input boxes retain their text and mapped cursor.
Original captures remain available to the desktop. Arbitrary code whitespace is
not collapsed and explicit paragraph/code newlines are not guessed away.

Recovery adopts the existing tmux pane dimensions, without resizing running
processes. If dimensions could not be read, frames pause until a viewport request
verifies them; a mobile request can verify dimensions without resizing.

Screen and snapshot events carry actual `cols` and `rows`, plus a `gridVersion`.
Resizing invalidates captures in progress. Clients discard older versions and
replace old-width scrollback with a fresh snapshot before applying new screen
frames. If tmux dimensions cannot be verified, frames pause until a subsequent
viewport request successfully verifies them. `dynamicWidth: true` advertises
support, allowing clients to retain the fixed-grid fallback for older servers.
Legacy resize requests cannot take over source dimensions.

With `fullRows: true`, frames preserve trailing blank screen rows, and desktop
xterm views may have additional rows above the source screen to display history.
Live screen updates overwrite only the source-screen region, preserving the
extra history rows above it. Resizing replays applied frames at the new height.
Older server frames retain the source height on desktop. Full-screen programs
with no server scrollback cannot supply extra history.
Desktop fits its source grid without horizontal overflow. Source snapshots and
cursors are captured together so cursor coordinates do not come from a previous
screen while output is streaming.

Frames optionally carry `wrappedRows`, indices of source rows with a verified
terminal soft wrap. The backend captures normal and `-J` text plus the cursor
in one tmux command queue, and validates every physical row before publishing
these indices. Mobile joins those boundaries before wrapping at its own width;
it never infers paragraphs from prose. A paragraph crossing history and screen
is rebuilt from cached source coordinates, including during live updates.
Wrap metadata changes trigger an update even if the visible characters match.
Inconsistent captures fall back to the unchanged physical rows.

There is a source limitation: tmux 3.0a's joined capture exports unused cells
before wide characters as spaces, indistinguishable from spaces actually written
by the application ([upstream implementation](https://github.com/tmux/tmux/blob/3.0a/grid.c#L843-L905)).
Historical explicit newlines emitted by a CLI do not carry enough metadata to
reconstruct its original paragraphs. A wider desktop cannot safely merge them
without the original message data. No heuristic paragraph joining is performed.
Those spaces are preserved; deleting them could change words or code. This is a
terminal-grid projection, not a lossless reconstruction of the application's
original text stream. Applications that print explicit line breaks keep them.

Session visibility/order, every workspace's other open tabs, the workspace list
and process state are shared. Display scale, scroll position, the tab in view
and viewport dimensions are client concerns. Application
history navigation (PageUp/PageDown) is still input to the shared process and
therefore affects its output on other devices.

## Agent sessions read from their transcript (대화)

The terminal grid cannot give an agent's paragraphs back. Claude Code breaks
each answer into rows at the session's width and ends every row with a newline;
in 12 live sessions (2026-12-05) tmux marked 0–1 of about 3,000 rows as
soft-wrapped. Every narrower view above re-wraps rows whose original breaks are
lost. Antigravity (`agy`) writes its answers the same way (0–16 soft wraps in
three live sessions). So a Claude, Codex or Antigravity session on the hub opens
on **대화**: its own
transcript, rendered as Markdown at the viewing device's width. Wide tables and
code scroll inside their own block. Tool runs fold into one line each (name,
what it acted on, ✓/✕), and their input and output are read only when opened.
Reasoning is never shown. **터미널** shows the grid described above until
another session or tab is opened (the choice isn't remembered), and every other
program shows the terminal.

The session's transcript is found through the agent's own process. An open log
descriptor, or Claude Code's per-process registry (`~/.claude/sessions/<pid>.json`)
when its process start time matches, identifies it. On 2026-12-05 this matched
27 of 31 live agent sessions in about 3 ms each. The rest (two agents in one
pane, no registry) fall back to choosing a transcript from the workspace by
hand; the newest file is never assumed. Without a transcript the pane shows the
terminal and says why.

Antigravity keeps each conversation in its own SQLite file
(`~/.gemini/antigravity-cli/conversations/<id>.db`), one protobuf step per row;
`backend/antigravity.py` reads the fields matched on CLI 1.5.23 (the user's
text, the answer, tool calls and results, compactions). A running `agy` holds a
lock in `presence/` for the conversation on screen only and moves it on
`/clear`, while it keeps the old file open; the lock, not an open file, binds
the pane. On 2026-12-05 this bound 3 of 4 live `agy` sessions; the fourth held
no lock and falls back to choosing by hand. Steps are numbered, and a step is
written again while its tool runs or its answer streams, so a page's `end` is the
first step that may still change and the next read starts there.

A page returns its `end`, and the view then asks only for records appended after
it, every 2 s: about 0.1 ms and 100 bytes when nothing is new. An offset that is
not a record boundary, or a transcript replaced since, starts the page again.
Remote-host transcripts are not relayed yet; those sessions show the terminal.

What exists only on the terminal stays live under the conversation: the status
line, the input box and any question the agent asks. The strip starts at Claude
Code's or Antigravity's input-box rule, at a question's rule, or at Codex's
prompt, with the status line (including Antigravity's braille spinner) above it, and is re-wrapped like the phone's view. Numbered choices
also appear as buttons that send their digit. The page marks the session
`screen-only`, so each snapshot reaches it cut to the screen rows (about 5 KB
instead of 220–330 KB of history), and the history isn't captured at all while no
viewer shows it. The mark goes ahead of `active`, also after a reconnect.

On a desktop the conversation also takes the keyboard, as the terminal does. A
click in it or in the strip focuses a hidden field, and keys reach the session
as xterm would send them; page keys scroll the conversation. Korean text goes
once the IME commits each syllable. Only unit tests cover the key bytes and the
composition order so far; IME behaviour differs by browser and OS and has not
been checked in a real browser. Phones keep the input card.

Native Copy in the terminal maps selected display rows back to their logical
source, preserving spaces, Unicode and actual newlines without adding
display-wrap newlines to commands/URLs. Verified tmux soft wraps join; explicit
breaks remain. HTTP(S) links spanning visual wraps keep their complete
destination.

## Verification

Command tests check that no viewer resizes a running session (also on real
tmux), the start width and its relay to agents, bounds, lease expiry, actual-size
verification, remote client identity, legacy compatibility and recovery without
resizing. Desktop tests check scaling within 10%, re-wrapping in a narrower pane
with tables whole, and that row-by-row updates end where a full redraw does.
Capture tests check a consistent screen/history/cursor. Renderer tests cover
stale frame rejection, desktop height, mobile wrapping of Hangul/emoji/combining
characters, natural word boundaries, verified soft-wrap metadata, cursor
remapping, font/width changes and removal of stale screen rows.
An isolated tmux/browser fixture compares the complete captured text to both
clients, including history and the rightmost columns, after desktop resizing,
phone rotation and mobile font changes. It also checks simultaneous phone viewers,
no horizontal overflow, and no source resize caused by phones. No real user
process receives test input.

The October 2 native mobile renderer is covered by DOM and actual terminal-core
tests, including live history caching, range retention, Unicode, status layout,
font/width changes and Enter/Send separation. Real browser/iPhone checks were not
run in this restricted container because they would require an unsafe sandbox
bypass; older browser checks listed above concern the previous renderer.
The native renderer and Enter/Send changes were deployed on October 2 as
`safe-mobile-security-20261002`; the served assets match the staged build.

October 4 adds copy/source mapping tests, safe wrapped links, transcript identity
and pagination tests, and synthetic Playwright phone/desktop cases under
`frontend/e2e`. The browser runner refuses root and requires the sandbox. Listing
those cases is not an execution result. Real iPhone momentum, native selection
handles, keyboard and rotation checks still require a connected device; no
unsafe browser fallback is permitted.
