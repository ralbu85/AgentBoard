import {createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {configureDefaultFonts, defineDocxPlugin, DocxEditor, preloadDocxEngine, type DocxEditorRef, type DocxPluginContext, type DocxPluginGeometry} from '@betteroffice/docx-react'
import {retainPreloadedResidentEngineWorker} from '@betteroffice/docx/yrs'
import '@betteroffice/docx-react/styles.css'
import ko from '@betteroffice/docx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps} from './OfficeEditor'
import {usePageKeys, useTakeKeys} from './pageKeys'
import {clearChanges, noteOutside, useChanges, WAS_FOLDED, type Change} from './changeMarks'
import {ChangeNav, stepChange} from './DocSurface'
import {changeAtPlace, changeParagraph, docxText, inBody, markRange, marksOf, revertSteps, type DocxMark, type DocxText} from './docxChanges'

// Its layout measures with the bundled faces (metric twins of the Office fonts; Noto for Korean), fetched as needed.
configureDefaultFonts({load: () => import('@betteroffice/fonts')})

// What changed outside the tab (an agent's write) is marked against the text the
// tab showed before the new version replaced it, kept here per tab for the page's life.
const shown = new Map<string, string>()
// ms after the last edit before the text is read again: each read waits for typing to be
// committed and runs in the editor's worker, so not at every pause between words.
const READ_QUIET = 1000

// While a Word document is open, a warm engine (its worker started, its code loaded and
// run once) waits for the next editor: each version an agent writes opens a new one, which
// would otherwise start cold and type and save slowly for a while. Not on phones, for memory.
const SPARE_AFTER = 2000   // ms after an editor is ready, so its own pages come first
const SPARE_KEPT = 30_000  // ms after the last Word editor closes
let editors = 0, letGo = 0
let spare: (() => void) | null = null
function holdSpare() {
  if (!editors || window.innerWidth <= 768) return
  void preloadDocxEngine().catch(() => {})
  const held = retainPreloadedResidentEngineWorker()
  spare?.()
  spare = held
}
function useSpareEngine() {
  useEffect(() => {
    editors++
    window.clearTimeout(letGo)
    return () => {
      if (--editors === 0) letGo = window.setTimeout(() => { spare?.(); spare = null }, SPARE_KEPT)
    }
  }, [])
}

interface Marks { doc: DocxText | null; marks: DocxMark[][]; at: number }
const MarksContext = createContext<Marks>({doc: null, marks: [], at: -1})

type Rect = {x: number; y: number; width: number; height: number; pageIndex: number}
const place = (r: Rect) => ({left: r.x, top: r.y, width: r.width, height: r.height})

/** The marks, drawn in the editor's overlay layer over its pages, never into the
 *  document: a changed paragraph's text tinted with a bar beside it, its new
 *  words stronger, a red line where paragraphs went. */
function ChangeOverlay({geometry}: {geometry: DocxPluginGeometry}) {
  const {doc, marks, at} = useContext(MarksContext)
  if (!doc) return null
  const out: ReactNode[] = []
  marks.forEach((list, k) => list.forEach((mark, j) => {
    const g = geometry.getAnchorGeometry({kind: 'range', version: doc.version, range: markRange(mark)})
    if (!g.ok) return
    const key = `${k}.${j}`, current = k === at ? ' current' : ''
    if (mark.kind === 'word') {
      g.rects.forEach((r, i) => out.push(<div key={`${key}.${i}`} className="docx-changed-word" style={place(r)}/>))
    } else if (mark.kind === 'gone') {
      const a = g.anchor, right = Math.max(g.pageRect.x + g.pageRect.width - (a.x - g.pageRect.x), a.x + 40)
      out.push(<div key={key} className={`docx-gone${current}`} style={{left: a.x, top: mark.below ? a.y + a.height + 1 : a.y - 3, width: right - a.x}}/>)
    } else {
      g.rects.forEach((r, i) => out.push(<div key={`${key}.${i}`} className="docx-changed-line" style={place(r)}/>))
      // One bar per page the paragraph is on; an empty paragraph has only its caret's box.
      const pages = new Map<number, Rect[]>()
      for (const r of g.rects.length ? g.rects : [g.anchor]) pages.set(r.pageIndex, [...pages.get(r.pageIndex) || [], r])
      for (const [page, rects] of pages) {
        const top = Math.min(...rects.map(r => r.y)), bottom = Math.max(...rects.map(r => r.y + r.height))
        out.push(<div key={`${key}.bar${page}`} className={`docx-changed-bar${current}`} style={{left: Math.min(...rects.map(r => r.x)) - 9, top, height: bottom - top}}/>)
      }
    }
  }))
  return <>{out}</>
}

/** What a change replaced, for the change chosen with ↑ ↓ or a click, and 되돌리기 while editing. */
function ChangeWas({change, n, onRevert, onClose}: {change: Change; n: number; onRevert?: () => void; onClose: () => void}) {
  const {was, removed} = change
  const lines = was ? was.replace(/\n$/, '').split('\n').length : 0
  const [open, setOpen] = useState(false)
  const text: ReactNode[] = []
  let at = 0
  removed.forEach((r, i) => { text.push(was.slice(at, r.from), <del key={i}>{was.slice(r.from, r.to)}</del>); at = r.to })
  text.push(was.slice(at).replace(/\n$/, ''))
  const label = !was ? '새로 들어간 문단' : change.to === change.from ? `지운 문단 ${lines}개` : '바뀌기 전'
  return <div className="cm-change-was docx-was" role="region" aria-label="바뀌기 전 내용">
    <div className="cm-change-was-head">
      <span>바뀐 곳 {n} · {label}</span>
      {lines > WAS_FOLDED && <button type="button" onClick={() => setOpen(!open)} title="바뀌기 전 내용을 펼치거나 접습니다">{open ? '접기' : '펼치기'}</button>}
      {onRevert && <button type="button" onClick={onRevert} title="이 자리를 바뀌기 전 내용으로 되돌립니다. 되돌리기도 실행 취소할 수 있습니다">되돌리기</button>}
      <button type="button" onClick={onClose} title="이 상자를 닫습니다. 표시는 그대로입니다">닫기</button>
    </div>
    {was && (lines <= WAS_FOLDED || open) && <div className="cm-change-was-text">{text}</div>}
  </div>
}

const toast = (message: string) => useToasts.getState().push(message)
/** READ_QUIET, cut short when the next edit supersedes the wait. */
const quiet = (signal: AbortSignal) => new Promise<void>(done => {
  if (signal.aborted) return done()
  const later = window.setTimeout(done, READ_QUIET)
  signal.addEventListener('abort', () => { window.clearTimeout(later); done() }, {once: true})
})

/** A Word document in BetterOffice's DOCX editor: pages laid out as Word does. */
export default function DocxPane(props: OfficePaneProps) {
  const {bytes, name, readOnly, marksKey, toolbar} = props
  const latest = useRef(props)
  latest.current = props
  const ready = useRef(false)
  const api = useRef<DocxEditorRef | null>(null)
  const plugged = useRef<DocxPluginContext<null> | null>(null)
  useEffect(() => () => latest.current.onPlace(null), [])
  useSpareEngine()
  // Switching to 편집 may start an engine from the spare; another then waits for the next editor.
  const mode = useRef(readOnly)
  useEffect(() => {
    if (mode.current === readOnly) return
    mode.current = readOnly
    const later = window.setTimeout(holdSpare, SPARE_AFTER)
    return () => window.clearTimeout(later)
  }, [readOnly])

  // The document's text as the editor has it, read after it opens and after edits;
  // the first read of a new version notes what changed since the last one shown.
  const [doc, setDoc] = useState<DocxText | null>(null)
  const first = useRef(true)
  const onText = useRef((next: DocxText | null) => {
    const key = latest.current.marksKey
    if (next && first.current) {
      first.current = false
      const before = shown.get(key)
      if (before !== undefined) noteOutside(key, before, next.text)
    }
    if (next) shown.set(key, next.text)
    setDoc(next)
  })
  const plugin = useMemo(() => {
    const read = async (context: DocxPluginContext<null>) => {
      const res = await context.read.readStories({stories: ['body', 'tableCell'], view: 'accepted'}).catch(() => null)
      if (context.signal.aborted) return   // a newer edit reads again
      const body = res?.ok ? res.stories.filter(s => inBody(s.story)) : []
      // A document too long to read whole, or a story that couldn't be read, isn't marked.
      if (!res?.ok || res.truncated || body.some(s => !s.ok)) { onText.current(null); return }
      onText.current(docxText(res.version, body.flatMap(s => s.ok ? [s] : [])))
    }
    // The editor runs one event at a time and aborts one when the next of its kind comes: edits read once they pause.
    return defineDocxPlugin<null>({
      id: 'agentboard-changes',
      createState: () => null,
      initialize: context => { plugged.current = context },
      onEvent: async (context, event) => {
        plugged.current = context
        if (event.type === 'document-change') await quiet(context.signal)
        else if (event.type !== 'load') return
        if (!context.signal.aborted) await read(context)
      },
      overlay: ChangeOverlay,
    })
  }, [])

  const changes = useChanges(marksKey, doc?.text ?? null)
  const marks = useMemo(() => doc ? changes.map(c => marksOf(c, doc)) : [], [changes, doc])
  const [at, setAt] = useState(-1)
  useEffect(() => { if (at >= changes.length) setAt(-1) }, [at, changes.length])
  const show = (step: number) => {
    if (!marks.length) return
    const k = stepChange(at, marks.length, step)
    setAt(k)
    const target = changeParagraph(marks[k])
    // Not selecting it, so typing doesn't replace it; a throw here would stop the plugin.
    if (target) void plugged.current?.run(async context => {
      try { await context.navigation.scrollToParagraph(target, {expectVersion: context.snapshot.version}) } catch { /* replaced meanwhile */ }
    })
  }
  // A click on a marked paragraph shows what it replaced.
  const pick = async (x: number, y: number) => {
    if (!marks.length || !api.current) return
    const target = (await api.current.readPositionAtPoint(x, y).catch(() => null))?.target
    const k = target ? changeAtPlace(marks, target.story, target.start.paraId) : -1
    if (k >= 0) setAt(k)
  }
  const revert = async (k: number) => {
    const editor = api.current
    if (!doc || !editor || !changes[k]) return
    const plan = revertSteps(changes[k], doc)
    if ('error' in plan) { toast(plan.error); return }
    try {
      const res = await editor.applyEdits({expectVersion: doc.version, steps: plan.steps})
      if (!res.ok) toast(res.failure.code === 'stale-version' ? '문서가 방금 바뀌었습니다. 잠시 뒤 다시 눌러 주세요.' : `되돌리지 못했습니다: ${res.failure.message || res.failure.code}`)
    } catch (e) {
      toast(`되돌리지 못했습니다: ${e instanceof Error ? e.message : ''}`)
    }
  }

  // While reading, ← → turn the pages (its caret, left by a click, would take them); ↑ ↓ stay the document's.
  const pane = useRef<HTMLDivElement>(null)
  useTakeKeys(pane, () => { if (latest.current.readOnly) pane.current?.focus({preventScroll: true}) })
  usePageKeys(pane, (by, upright) => {
    const view = api.current, to = view ? view.getCurrentPage() + by : 0
    if (!view || !readOnly || upright || to < 1 || to > view.getTotalPages()) return false
    view.scrollToPage(to)
    return true
  }, {first: true})

  const editor = useMemo(() => <DocxEditor documentBuffer={bytes} documentName={name} readOnly={readOnly} mode={readOnly ? 'viewing' : 'editing'}
    i18n={ko} showRuler={false} downloadOnSave={false} plugins={[plugin]}
    onSaveRequest={() => { latest.current.onSaveKey(); return false }}
    onDocumentChange={() => { if (ready.current && !latest.current.readOnly) latest.current.onEdit() }}
    onReady={ref => {
      ready.current = true
      api.current = ref
      // A later page waits for the layout to reach it.
      const was = latest.current.place
      if (was && 'page' in was && was.page > 1) ref.scrollToPage(was.page)
      latest.current.onPlace(() => ({page: ref.getCurrentPage()}))
      latest.current.onExport({bytes: async () => {
        const out = await ref.save()
        if (!out) throw new Error('편집기가 문서를 내보내지 못했습니다.')
        return new Uint8Array(out)
      }})
      window.setTimeout(holdSpare, SPARE_AFTER)
    }}
    onError={(error, info) => {
      if (!ready.current && !info?.recoverable) latest.current.onFail(error.message)
      else toast(`워드 편집기: ${error.message}`)
    }}/>, [bytes, name, readOnly, plugin])

  return <div ref={pane} tabIndex={-1} className="docx-pane">
    {toolbar && createPortal(<ChangeNav count={changes.length} at={at} onStep={show} onClear={() => clearChanges(marksKey)}/>, toolbar)}
    {at >= 0 && changes[at] && <ChangeWas key={at} change={changes[at]} n={at + 1} onClose={() => setAt(-1)}
      onRevert={readOnly ? undefined : () => void revert(at)}/>}
    <div className="docx-pane-editor" onClick={e => void pick(e.clientX, e.clientY)}>
      <MarksContext.Provider value={{doc, marks, at}}>{editor}</MarksContext.Provider>
    </div>
  </div>
}
