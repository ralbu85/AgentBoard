import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode} from 'react'
import {CodeEditor} from './CodeEditor'
import type {Memo, SelectionInfo} from './FileContent'
import {isEditableFile, useStore, type ViewerTab} from '../../store'
import {MOD, quietJson, readPref, useDocSync, writePref, type SaveState} from './docSync'
import {HtmlPreview} from './HtmlPreview'
import {MarkdownPreview} from './MarkdownPreview'
import {KindMark} from '../KindMark'
import {kindOfTab} from '../../fileKinds'
import {TexOutline} from './TexOutline'
import {TexPdf} from './TexPdf'
import {WorkbenchIcon} from '../WorkbenchIcon'
import {lintKind} from './lint'
import {DataTable} from './DataTable'
import {delimiterOf, parseCsv} from './csv'
import {langOf, openFileTab, openPath} from './openFile'
import type {DocumentFile} from './documentFile'
import {clearChanges, marksKey, noteOutside, useChanges} from './changeMarks'

/** Every text file tab is a DocSurface: one toolbar (the file's kind, 보기 /
 *  편집 / 나란히 / 원본, its view's tools, save state), one disk banner and one
 *  save policy (docSync). A format only supplies its rendered view, which edits
 *  through `DocEdit` and puts its tools in the toolbar (`slot`). Notebooks reuse
 *  the toolbar pieces and the modes. */

// 보기 never edits on a click; 편집 edits where it is rendered; 나란히 adds the source.
export type DocMode = 'view' | 'edit' | 'split' | 'source'
type Kind = 'html' | 'markdown' | 'tex' | 'table' | 'code'
const kindOf = (tab: ViewerTab): Kind => tab.type === 'markdown' ? 'markdown' : /\.tex$/i.test(tab.name) ? 'tex'
  : tab.type === 'code' && /\.html?$/i.test(tab.name) ? 'html' : tab.type === 'code' && /\.(csv|tsv)$/i.test(tab.name) ? 'table' : 'code'
// A LaTeX file is shown with the PDF made from it; it opens side by side.
// Each kind names its rendered view after what it shows; the modes keep one order.
const TEX_MODES: DocMode[] = ['view', 'split', 'source']
const KIND_LABELS: Partial<Record<Kind, Partial<Record<DocMode, string>>>> = {tex: {view: 'PDF'}, html: {view: '페이지'}, table: {view: '표'}}
const TABLE_TITLES: Partial<Record<DocMode, string>> = {view: '표로 봅니다. 고치려면 나란히나 원본에서 고칩니다', split: '원본을 고치며 표를 봅니다'}
const TABLE_ROWS = 2000   // a table this long is read in 원본 past here
const TEX_TITLES: Partial<Record<DocMode, string>> = {
  view: '이 파일로 만든 PDF만 봅니다',
  split: '원본과 그 PDF를 나란히 봅니다. PDF를 누르면 원본의 그 줄로, 원본을 누르면 PDF의 그 자리로 갑니다',
  source: '원본만 봅니다',
}
const EDIT_PREF = 'agentboard.doc.edit'   // the old ✎ switch: who had it on starts in 편집
const UNDO_LIMIT = 50
export const EDIT_HINT = `글자를 클릭해 그 자리에서 고칩니다. Enter 저장 · Shift+Enter 줄바꿈 · ${MOD}+Enter 같은 수준에 추가 · Esc 닫기`

/** What a rendered view gets from the surface around it. */
export interface DocEdit {
  writable: boolean
  editing: boolean                                      // a click edits (편집, 나란히)
  current: () => string                                 // the buffer, ahead of the prop while an edit travels the store
  apply: (base: string, next: string) => void           // an inline edit: an undo step, the buffer, saved at once
  undo: () => void
  setPaused: (paused: (() => boolean) | null) => void   // an inline editor is open: hold disk loads and undo
  reread: () => Promise<void>                           // read the file from disk now (새로고침)
  showSource?: (range: {from: number; to: number} | null) => void   // 원문: this part of the file in the source
}

/** The mode a kind of document was last shown in, among `allowed` (the first is the fallback). */
export function useDocMode(name: string, allowed: DocMode[]) {
  const key = `agentboard.doc.view.${name}`
  const [mode, setState] = useState<DocMode>(() => {
    const saved = readPref(key) as DocMode | null
    if (saved && allowed.includes(saved)) return saved
    const old = readPref(`agentboard.doc.mode.${name}`)   // from before 편집 was a mode
    const was: DocMode = old === 'source' || old === 'split' ? old : readPref(EDIT_PREF) === '1' ? 'edit' : 'view'
    return allowed.includes(was) ? was : allowed[0]
  })
  const setMode = (next: DocMode) => { setState(next); writePref(key, next) }
  return [allowed.includes(mode) ? mode : allowed[0], setMode] as const
}

const MODES: Record<DocMode, [string, string]> = {
  view: ['보기', '읽기만 합니다. 클릭해도 고쳐지지 않습니다'],
  edit: ['편집', EDIT_HINT],
  split: ['나란히', '원문과 미리보기를 나란히 봅니다. 미리보기에서도 고칠 수 있습니다'],
  source: ['원본', '원본만 봅니다'],
}
export const ModeSwitch = ({modes, mode, onChange, titles = {}, labels = {}}: {modes: DocMode[]; mode: DocMode; onChange: (mode: DocMode) => void
  titles?: Partial<Record<DocMode, string>>; labels?: Partial<Record<DocMode, string>>}) =>
  <div className="doc-modes" role="group" aria-label="보기 방식">
    {modes.map(m => <button key={m} aria-pressed={mode === m} onClick={() => onChange(m)} title={titles[m] ?? MODES[m][1]}>{labels[m] ?? MODES[m][0]}</button>)}
  </div>

// The faces a LaTeX source can be read in (Latin; Hangul stays Pretendard).
const PROSE_FONTS = [
  {id: 'sans', label: '기본', family: 'var(--font-sans)', title: 'Pretendard · 앱의 본문 글꼴'},
  {id: 'literata', label: '명조', family: '"Literata Variable", var(--font-sans)', title: 'Literata · 화면에서 긴 글을 읽도록 만든 명조'},
  {id: 'source-serif', label: '논문 명조', family: '"Source Serif 4 Variable", var(--font-sans)', title: 'Source Serif 4 · 인쇄된 논문에 가까운 명조'},
  {id: 'atkinson', label: '또렷한 고딕', family: '"Atkinson Hyperlegible Next Variable", var(--font-sans)', title: 'Atkinson Hyperlegible Next · 1 l I, 0 O처럼 헷갈리는 글자를 뚜렷이 구분'},
]
const FONT_PREF = 'agentboard.tex.font'
// A LaTeX source shows its outline unless it was closed; a Markdown document once it is asked for.
const OUTLINE_PREFS: Partial<Record<Kind, [string, boolean]>> = {tex: ['agentboard.tex.outline', true], markdown: ['agentboard.md.outline', false]}
// A line to show in a file: a click on the PDF, or a name in a conversation, went there.
const waitingLine = new Map<string, number>()
const openSurfaces = new Map<string, () => void>()
/** Open a file with `open` and show a line of it (0: none), also when its tab is open already. */
export async function showLineOf(path: string, line: number, open: () => Promise<boolean>) {
  if (line) waitingLine.set(path, line)
  if (await open()) openSurfaces.get(path)?.()
  else waitingLine.delete(path)
}
const lineRange = (text: string, line: number) => {
  let from = 0
  for (let k = 1; k < line; k++) {
    const next = text.indexOf('\n', from)
    if (next < 0) return null
    from = next + 1
  }
  const end = text.indexOf('\n', from)
  return {from, to: end < 0 ? text.length : end}
}

const SAVE_TEXT: Record<SaveState, string> = {saved: '저장됨', pending: '수정됨', saving: '저장 중…', error: '저장 실패 · 다시 시도 중', conflict: '저장 멈춤'}
export function SaveBadge({state, error}: {state: SaveState; error?: string}) {
  return <span className={`doc-save doc-save-${state}`} role="status"
    title={error || '편집은 자동으로 저장되고, 에이전트가 파일을 바꾸면 1초 안에 반영됩니다.'}>{SAVE_TEXT[state]}</span>
}
export const DocBanner = ({children}: {children: ReactNode}) => <div className="doc-banner" role="status">{children}</div>
/** ↑ 바뀐 곳 k/N ↓ 확인: where the file changed outside the tab since the reader looked (changeMarks), in every kind of document. */
export function ChangeNav({count, at, onStep, onClear}: {count: number; at: number; onStep: (step: number) => void; onClear: () => void}) {
  if (!count) return null
  return <div className="doc-group doc-changes" role="group" aria-label="바깥에서 바뀐 곳">
    <button className="doc-tool icon" onClick={() => onStep(-1)} title="이전 바뀐 곳" aria-label="이전 바뀐 곳"><WorkbenchIcon name="chevron-up"/></button>
    <span className="doc-changes-count" title="에이전트처럼 이 탭 밖에서 파일을 바꾼 곳입니다. 본문에 표시되어 있고, 그 자리를 고치면 확인한 것으로 봅니다">
      바뀐 곳 {at >= 0 && at < count ? `${at + 1}/${count}` : count}
    </span>
    <button className="doc-tool icon" onClick={() => onStep(1)} title="다음 바뀐 곳" aria-label="다음 바뀐 곳"><WorkbenchIcon name="chevron-down"/></button>
    <button className="doc-tool with-icon" onClick={onClear} title="표시를 모두 지웁니다. 내용은 그대로입니다"><WorkbenchIcon name="check"/>확인</button>
  </div>
}
/** The change ↑ ↓ moves to from `at`: the first or last when none is chosen. */
export const stepChange = (at: number, count: number, step: number) =>
  at < 0 || at >= count ? (step > 0 ? 0 : count - 1) : (at + step + count) % count
/** A document edited in its own editor (Hangul, Word, Excel, PowerPoint) whose file changed on disk under unsaved work. */
export function DocumentBanner({doc}: {doc: DocumentFile}) {
  if (!doc.outside) return null
  return <DocBanner>
    <span>이 탭에서 고치는 동안 파일이 바깥에서 바뀌어 자동 저장을 멈췄습니다. 어느 쪽을 남길까요?</span>
    <button className="doc-tool" onClick={doc.reread}>디스크 버전 불러오기</button>
    <button className="doc-tool" onClick={() => void doc.keepMine()}>이 탭 내용으로 저장</button>
  </DocBanner>
}

// 나란히: how much of the width the source takes, dragged on the line between them.
const SPLIT_MIN = 0.2, SPLIT_MAX = 0.8
const within = (ratio: number) => Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, ratio))
function SplitDivider({ratio, onRatio}: {ratio: number; onRatio: (ratio: number, done?: boolean) => void}) {
  const drag = useRef<{left: number; width: number} | null>(null)
  const end = () => {
    if (!drag.current) return
    drag.current = null
    document.body.classList.remove('resizing-doc')
    onRatio(ratio, true)
  }
  return <div className="doc-divider" role="separator" aria-orientation="vertical" aria-label="원본과 보기 사이 폭 (←/→, 두 번 누르면 반반)"
    aria-valuemin={SPLIT_MIN * 100} aria-valuemax={SPLIT_MAX * 100} aria-valuenow={Math.round(ratio * 100)} tabIndex={0}
    onPointerDown={e => {
      const before = e.currentTarget.previousElementSibling, after = e.currentTarget.nextElementSibling
      if (e.button !== 0 || !before || !after) return
      e.preventDefault()
      const a = before.getBoundingClientRect(), b = after.getBoundingClientRect()
      drag.current = {left: a.left, width: b.right - a.left}
      e.currentTarget.setPointerCapture(e.pointerId)
      document.body.classList.add('resizing-doc')   // a preview's iframe would take the pointer
    }}
    onPointerMove={e => { const d = drag.current; if (d && d.width > 0) onRatio(within((e.clientX - d.left) / d.width)) }}
    onPointerUp={end} onLostPointerCapture={end}
    onDoubleClick={() => onRatio(0.5, true)}
    onKeyDown={e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      onRatio(within(ratio + (e.key === 'ArrowLeft' ? -0.02 : 0.02)), true)
    }}/>
}

/** A CSV or TSV file as a table, following its text as it is edited. */
function TableView({content, name}: {content: string; name: string}) {
  const {rows, more} = useMemo(() => parseCsv(content, delimiterOf(content, name), TABLE_ROWS), [content, name])
  return <DataTable rows={rows} more={more}/>
}

export function DocSurface({tab, ownerKey, memos, onContextMenu, onViewChange, away = false}: {
  tab: ViewerTab; ownerKey: string; memos?: Memo[]
  away?: boolean   // kept mounted behind another tab
  onContextMenu?: (info: SelectionInfo) => void
  onViewChange?: (view: NonNullable<ViewerTab['viewState']>) => void
}) {
  const kind = kindOf(tab), rendered = kind !== 'code', writable = isEditableFile(tab)
  const prose = kind === 'tex'
  const [fontId, setFontId] = useState(() => readPref(FONT_PREF) || 'sans')
  const font = PROSE_FONTS.find(f => f.id === fontId) || PROSE_FONTS[0]
  const local = JSON.parse(ownerKey)[0] === 'local'
  const modes: DocMode[] = !rendered ? ['source'] : kind === 'tex' ? TEX_MODES : kind === 'table' ? (writable ? ['view', 'split', 'source'] : ['view', 'source'])
    : writable ? ['view', 'edit', 'split', 'source'] : ['view', 'source']
  const [mode, setMode] = useDocMode(kind, kind === 'tex' ? ['split', 'view', 'source'] : modes)
  const splitKey = `agentboard.doc.split.${kind}`
  const [ratio, setRatio] = useState(() => { const saved = Number(readPref(splitKey)); return saved >= SPLIT_MIN && saved <= SPLIT_MAX ? saved : 0.5 })
  const resize = (next: number, done?: boolean) => { setRatio(next); if (done) writePref(splitKey, next.toFixed(3)) }
  // A LaTeX source's outline beside it, marking the section at the top of the view.
  const outlinePref = OUTLINE_PREFS[kind]
  const [outlineOn, setOutlineOn] = useState(() => !!outlinePref && (outlinePref[1] ? readPref(outlinePref[0]) !== '0' : readPref(outlinePref[0]) === '1'))
  const outlined = outlineOn && (kind === 'markdown' || kind === 'tex' && mode !== 'view')
  // A heading picked in a Markdown document's outline, put at the top of its rendered view.
  const [goTo, setGoTo] = useState<{at: number; seq: number; center?: boolean}>()
  const [topLine, setTopLine] = useState(1)
  // A line of the source to show in its PDF (a click in it, or an outline entry).
  const [pdfTarget, setPdfTarget] = useState<{line: number; seq: number}>()
  // The source line linked to the PDF: marked in the source, its spot marked in the PDF.
  const [linked, setLinked] = useState<{line: number; seq: number}>()
  const link = (line: number) => setLinked(l => ({line, seq: (l?.seq || 0) + 1}))
  const showInPdf = (line: number) => { link(line); setPdfTarget(t => ({line, seq: (t?.seq || 0) + 1})) }
  const editing = writable && (mode === 'edit' || mode === 'split')
  const [undoCount, setUndoCount] = useState(0)
  const undoStack = useRef<string[]>([])
  // The latest buffer, ahead of the prop while an edit travels the store.
  const contentRef = useRef(tab.content)
  const lastProp = useRef(tab.content)
  if (lastProp.current !== tab.content) { lastProp.current = tab.content; contentRef.current = tab.content }
  const paused = useRef<(() => boolean) | null>(null)
  // Where the file changed outside the tab since the reader looked, marked until 확인 or the next request.
  const changeKey = marksKey(ownerKey, tab.id)
  const sync = useDocSync(tab, ownerKey, {
    away,
    paused: () => !!paused.current?.(),
    onLoad: value => {
      if (tab.version && !tab.pending) noteOutside(changeKey, contentRef.current, value)
      undoStack.current = []; setUndoCount(0); contentRef.current = value   // undo must not revert the agent's write
    },
  })
  const changes = useChanges(changeKey, tab.content)
  const [changeAt, setChangeAt] = useState(-1)
  useEffect(() => { if (!changes.length) setChangeAt(-1) }, [changes])
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const [problemsSlot, setProblemsSlot] = useState<HTMLSpanElement | null>(null)
  const lintAs = lintKind(tab.name)
  const [reveal, setReveal] = useState<{from: number; to: number; seq: number; top?: boolean} | undefined>()

  const change = (value: string) => { contentRef.current = value; useStore.getState().updateTab(tab.id, value, ownerKey) }
  const doc: DocEdit = {
    writable, editing,
    current: () => contentRef.current,
    apply: (base, next) => {
      if (next === base) return
      undoStack.current.push(base)
      if (undoStack.current.length > UNDO_LIMIT) undoStack.current.shift()
      setUndoCount(undoStack.current.length)
      change(next)
      sync.flush()
    },
    undo: () => {
      if (paused.current?.()) return
      const value = undoStack.current.pop()
      setUndoCount(undoStack.current.length)
      if (value === undefined) return
      change(value)
      sync.flush()
    },
    setPaused: fn => { paused.current = fn },
    reread: sync.reread,
    showSource: range => {
      if (mode === 'view' || mode === 'edit') setMode(writable ? 'split' : 'source')
      if (range) setReveal(r => ({...range, seq: (r?.seq || 0) + 1}))
    },
  }
  // A place in the text, where this mode shows it (a PDF, page or table: in the source beside it).
  const showAt = (at: number) => {
    if (kind === 'markdown' && mode !== 'source') setGoTo(g => ({at, seq: (g?.seq || 0) + 1, center: true}))
    if (kind !== 'markdown' && (mode === 'view' || mode === 'edit')) setMode(writable && modes.includes('split') ? 'split' : 'source')
    if (kind !== 'markdown' || mode === 'split' || mode === 'source') setReveal(r => ({from: at, to: at, seq: (r?.seq || 0) + 1}))
  }
  // ↑ ↓ 바뀐 곳: the previous or next change.
  const showChange = (step: number) => {
    if (!changes.length) return
    const k = stepChange(changeAt, changes.length, step)
    setChangeAt(k)
    showAt(changes[k].from)
  }
  // A click on the PDF: its line, selected in the source (beside the PDF), or in the file it came from.
  const showLine = (line: number) => {
    const range = lineRange(contentRef.current, line)
    if (!range) return
    if (kind === 'tex') link(line)
    showAt(range.from)
  }
  const onSource = (file: string, line: number) => {
    if (file === tab.path) { showLine(line); return }
    void showLineOf(file, line, () => openPath(file, ownerKey))
  }
  const takeLine = useRef(() => {})
  takeLine.current = () => {
    const line = waitingLine.get(tab.path)
    if (line === undefined) return
    waitingLine.delete(tab.path)
    showLine(line)
  }
  useEffect(() => {
    const take = () => takeLine.current()
    take()
    openSurfaces.set(tab.path, take)
    return () => { if (openSurfaces.get(tab.path) === take) openSurfaces.delete(tab.path) }
  }, [tab.path])
  // An \input names a file from the main file's folder, where TeX runs.
  const openInput = async (name: string) => {
    const root: string = (await quietJson(`/api/tex-project?path=${encodeURIComponent(tab.path)}`).catch(() => null))?.root || tab.path
    const parts = root.split('/').slice(0, -1)
    for (const part of (/\.[a-z]+$/i.test(name) ? name : name + '.tex').split('/')) {
      if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part)
    }
    void openFileTab(parts.join('/'), ownerKey)
  }

  // The rendered markdown keeps its scroll position across tab switches (a
  // page kept behind another tab has none while it isn't laid out), and
  // across modes here (the tab hears of it only once scrolling rests).
  const scroller = useRef<HTMLDivElement>(null)
  const scrollTop = useRef(tab.viewState?.scrollTop || 0)
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || away) return
    el.scrollTop = scrollTop.current
    const save = () => { scrollTop.current = el.scrollTop; onViewChange?.({scrollTop: el.scrollTop}) }
    el.addEventListener('scroll', save, {passive: true})
    return () => el.removeEventListener('scroll', save)
  }, [mode, away])

  const showsPreview = rendered && mode !== 'source'
  const editsPreview = showsPreview && editing && kind !== 'tex' && kind !== 'table'   // a PDF or a table isn't edited where it is shown
  return <div className="doc-surface" tabIndex={-1} onKeyDown={e => {
    if (!editsPreview || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z' || (e.target as HTMLElement).closest('textarea, input, .cm-editor, [contenteditable]')) return
    e.preventDefault(); doc.undo()
  }}>
    <div className="doc-toolbar">
      <KindMark kind={kindOfTab(tab)}/>
      {rendered && <ModeSwitch modes={modes} mode={mode} onChange={setMode} titles={kind === 'tex' ? TEX_TITLES : kind === 'table' ? TABLE_TITLES : undefined} labels={KIND_LABELS[kind]}/>}
      {outlinePref && (kind === 'markdown' || mode !== 'view') && <button className="doc-tool with-icon" aria-pressed={outlineOn}
        title={kind === 'tex' ? '원본의 장·절과 초록, 부록, 참고문헌을 왼쪽에 보여 줍니다. 누르면 그 제목으로 갑니다' : '문서의 제목들을 왼쪽에 보여 줍니다. 누르면 그 제목으로 갑니다'}
        onClick={() => { setOutlineOn(!outlineOn); writePref(outlinePref[0], outlineOn ? '0' : '1') }}><WorkbenchIcon name="outline"/>목차</button>}
      {prose && mode !== 'view' && <select className="doc-select" aria-label="글꼴" value={font.id} title={font.title}
        onChange={e => { setFontId(e.target.value); writePref(FONT_PREF, e.target.value) }}>
        {PROSE_FONTS.map(f => <option key={f.id} value={f.id}>글꼴: {f.label}</option>)}
      </select>}
      {editsPreview && <button className="doc-tool with-icon" disabled={!undoCount} onClick={doc.undo} title={`미리보기에서 한 수정 되돌리기 (${MOD}+Z)`}><WorkbenchIcon name="undo"/>되돌리기</button>}
      <div className="doc-extras" ref={setSlot}/>
      {tab.encoding && <span className="doc-note" title={`이 파일은 ${tab.encoding.toUpperCase()}로 저장되어 있고, 같은 인코딩으로 저장합니다`}>{tab.encoding.toUpperCase()}</span>}
      <span className="doc-lint" ref={setProblemsSlot}/>
      {sync.waiting && <span className="doc-note" role="status" title="이 파일이 밖에서 바뀌었습니다. 고치던 문단을 저장하거나 닫으면 바뀐 내용이 나타납니다">새 내용 있음 · 편집을 마치면 보입니다</span>}
      <ChangeNav count={changes.length} at={changeAt} onStep={showChange} onClear={() => clearChanges(changeKey)}/>
      {writable ? <SaveBadge state={sync.state} error={sync.error}/> : <span className="doc-save" title="이 탭에서는 고칠 수 없는 파일입니다">읽기 전용</span>}
    </div>
    {sync.conflict && <DocBanner>
      <span>이 탭과 디스크의 파일이 같은 곳을 서로 다르게 고쳐 자동 저장을 멈췄습니다. 어느 쪽을 남길까요?</span>
      <button className="doc-tool" onClick={sync.keepDisk}>디스크 버전 불러오기</button>
      <button className="doc-tool" onClick={sync.keepMine}>이 탭 내용으로 저장</button>
    </DocBanner>}
    <div className={`doc-body doc-${mode}`} style={mode === 'split' ? {'--src': ratio, '--view': 1 - ratio} as CSSProperties : undefined}>
      {outlined && <TexOutline content={tab.content} markdown={kind === 'markdown'} topLine={topLine} onOpen={name => void openInput(name)}
        onJump={item => {
          if (mode === 'split' || mode === 'source') setReveal(r => ({from: item.from, to: item.from, top: true, seq: (r?.seq || 0) + 1}))
          if (kind === 'markdown' && mode !== 'source') setGoTo(g => ({at: item.from, seq: (g?.seq || 0) + 1}))
          if (kind === 'tex' && mode === 'split') showInPdf(item.line)
        }}/>}
      {(mode === 'split' || mode === 'source') && <CodeEditor content={tab.content} lang={kind === 'code' || kind === 'table' ? langOf(tab.name) || tab.lang : kind} memos={memos} readOnly={!writable} prose={prose} font={prose ? font.family : undefined}
        onChange={change} onSave={sync.flush} onContextMenu={onContextMenu} viewState={tab.viewState} onViewChange={onViewChange} reveal={reveal}
        onTop={outlined ? setTopLine : undefined} onCaretClick={kind === 'tex' && mode === 'split' ? showInPdf : undefined}
        linked={kind === 'tex' ? linked : undefined} lint={lintAs && writable ? {kind: lintAs, path: tab.path, local} : undefined} problemsSlot={problemsSlot} changes={changes}/>}
      {mode === 'split' && <SplitDivider ratio={ratio} onRatio={resize}/>}
      {showsPreview && (kind === 'html'
        ? <HtmlPreview content={tab.content} path={tab.path} local={local} doc={doc} slot={slot} onOpenFile={file => void openFileTab(file, ownerKey)}/>
        : kind === 'table' ? <TableView content={tab.content} name={tab.name}/>
        : kind === 'tex' ? <TexPdf tab={tab} target={pdfTarget} viewState={tab.viewState} onViewChange={onViewChange} onSource={onSource} toolbar={slot}/>
        : <div ref={scroller} className="doc-scroll">
          <MarkdownPreview content={tab.content} filePath={tab.path} local={local} doc={doc} slot={slot} delay={mode === 'split' ? 150 : 0} gutter onContextMenu={onContextMenu}
            onOpenFile={file => void openFileTab(file, ownerKey)} goTo={goTo} onTopLine={outlined ? setTopLine : undefined} changes={changes} away={away}/>
        </div>)}
    </div>
  </div>
}
