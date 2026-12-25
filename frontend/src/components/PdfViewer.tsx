import { memo, useEffect, useRef, useState, useCallback, useLayoutEffect, useMemo, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { acquirePdf, peekPdf } from './pdfCache'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { TextContent } from 'pdfjs-dist/types/src/display/api'
import { findIn, itemAt, offsetIn, pageText, rangeRects, readText, renderTextLayer, searchableOf, searchQuery, textContentOf, type Rect } from './pdfText'
import { destinationOf, linksOf, pageAt, type PdfLink } from './pdfNav'
import { CONTEXT, chatMessage, inOrder, locateQuote, newMemoId, onItsPage, roundRects, sameRects, usePdfMemos, type PdfMemo, type Place } from './pdfMemos'
import { rectsOf, usePdfNotes, type PdfNote } from './pdfNotes'
import { MemoChatButton } from './Viewer/memoChat'
import { useStore, viewerKey } from '../store'
import { useFileChanges } from './Viewer/docSync'
import { IconTool, PageControl, ZoomControl } from './Viewer/ToolbarControls'
import { canScroll, usePageKeys, useTakeKeys } from './Viewer/pageKeys'
import { WorkbenchIcon } from './WorkbenchIcon'
import { downloadFile } from '../transfers'

interface PdfPosition { page: number; zoom: number; pageOffset: number; pdfScrollLeft: number }
/** `path`: the file on this server; memos need it (a file browser preview has none). */
// Points (1/72 in) from a page's top left, as TeX sets it: what a SyncTeX map speaks.
type Box = [number, number, number, number]
interface Props {
  url: string; path?: string; viewState?: Partial<PdfPosition>; onViewChange?: (view: PdfPosition) => void
  onPick?: (page: number, x: number, y: number) => void   // a click on a page (not a drag, a memo or closing one): where, in points
  show?: {page: number; boxes: Box[]; seq: number}        // boxes on a page, in points: scrolled to and marked for a moment
  onPages?: (pages: PDFPageProxy[]) => void
  mark?: ReactNode                                         // what the file is, first in the toolbar
  toolbar?: HTMLElement | null                             // the toolbar of the page it is part of: its controls go there
}
const toPoints = (page: PDFPageProxy, fx: number, fy: number) => {
  const view = page.getViewport({scale: 1}), [x0, , , y1] = page.view
  const [x, y] = view.convertToPdfPoint(fx * view.width, fy * view.height)
  return [x - x0, y1 - y] as const
}
const toRect = (page: PDFPageProxy, [x, y, w, h]: Box): Rect => {
  const view = page.getViewport({scale: 1}), [x0, , , y1] = page.view
  const [ax, ay] = view.convertToViewportPoint(x0 + x, y1 - y), [bx, by] = view.convertToViewportPoint(x0 + x + w, y1 - y - h)
  return [Math.min(ax, bx) / view.width, Math.min(ay, by) / view.height, Math.abs(bx - ax) / view.width, Math.abs(by - ay) / view.height]
}
const ZOOM_LEVELS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
const clampZoom = (z: number) => Math.max(ZOOM_LEVELS[0], Math.min(ZOOM_LEVELS[ZOOM_LEVELS.length - 1], z))
// A wheel notch or a pinch's steps as a zoom factor: a notch about 0.8×, a pinch about its own scale.
const wheelFactor = (e: WheelEvent) => Math.exp(-Math.max(-50, Math.min(50, e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY)) / 200)
// Like pdf.js's maxCanvasPixels: past this a phone draws nothing at all, and a
// page costs 4 bytes a pixel, so a big zoom on a sharp screen draws a bit softer.
const MAX_CANVAS_PIXELS = 2 ** 24
const MAX_HITS = 2000
const SIDE_KEY = 'agentboard.pdf.memoList'
type PageEvents = Pick<HTMLAttributes<HTMLDivElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onClick'>

const percent = (v: number) => `${v * 100}%`
const box = (r: Rect): CSSProperties => ({left: percent(r[0]), top: percent(r[1]), width: percent(r[2]), height: percent(r[3])})
const clamp = (v: number) => Math.max(0, Math.min(1, v))

// Only paint pages near the viewport; the sized placeholders make page jumps
// possible immediately, without allocating a canvas for the entire document.
// The text goes over the picture so it can be selected; `marks` go between them,
// and the links over both. A page with nothing of its own drawn doesn't render
// again when the viewer does (scrolling, a memo elsewhere).
const PdfPage = memo(function PdfPage({ page, width, zoom, root, onText, onLink, marks, events, children }: {
  page: PDFPageProxy; width: number; zoom: number; root: RefObject<HTMLDivElement | null>
  onText?: (page: number, layer: HTMLElement | null) => void; onLink?: (link: PdfLink) => void
  marks?: ReactNode; events?: PageEvents; children?: ReactNode
}) {
  const element = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  const [links, setLinks] = useState<PdfLink[]>([])
  const base = page.getViewport({scale: 1})
  const cssWidth = Math.max(100, width - 24) * zoom
  const cssHeight = cssWidth * base.height / base.width
  const scale = cssWidth / base.width
  const report = useRef(onText); report.current = onText
  useEffect(() => {
    const observer = new IntersectionObserver(entries => setVisible(entries.some(e => e.isIntersecting)), {root: root.current, rootMargin: '700px'})
    if (element.current) observer.observe(element.current)
    return () => observer.disconnect()
  }, [page, root])
  useEffect(() => {
    const node = canvas.current
    if (!visible || !node) return
    // Drawn aside and copied in once done: a zoom or a new version of the file
    // keeps the old picture (stretched) until then, not a blank page.
    const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height * scale * scale)))
    const viewport = page.getViewport({scale: scale * ratio})
    const aside = document.createElement('canvas')
    aside.width = Math.ceil(viewport.width); aside.height = Math.ceil(viewport.height)
    // Emptied once used: a phone counts every canvas's memory until it is collected.
    const drop = () => { aside.width = 0; aside.height = 0 }
    const task = page.render({canvasContext: aside.getContext('2d')!, viewport})
    task.promise.then(() => {
      node.width = aside.width; node.height = aside.height
      node.getContext('2d')!.drawImage(aside, 0, 0)
      drop()
    }, drop) // cancelled when zooming, switching file, or leaving viewport
    return () => { task.cancel() }
  }, [page, visible, scale])
  useEffect(() => {
    const node = layer.current
    if (!visible || !node) return
    const task = renderTextLayer(page, node, page.getViewport({scale}))
    task.done.then(ok => { if (ok) report.current?.(page.pageNumber, node) }, () => {})
    return () => { task.cancel(); report.current?.(page.pageNumber, null) }
  }, [page, visible, scale])
  useEffect(() => {
    if (!visible) return
    let alive = true
    void linksOf(page).then(found => { if (alive) setLinks(found) })
    return () => { alive = false }
  }, [page, visible])
  return <div ref={element} className="pdf-page" data-page={page.pageNumber} {...events}
    style={{width: cssWidth, height: cssHeight, '--scale-factor': String(scale)} as CSSProperties}>
    {visible && <canvas ref={canvas} aria-label={`PDF ${page.pageNumber}페이지`} style={{width: cssWidth, height: cssHeight}} />}
    {marks}
    {visible && <div ref={layer} className="textLayer" />}
    {/* A link is followed here and only here: not a pick for the source beside it, not a memo. */}
    {visible && links.length > 0 && <div className="pdf-links">
      {links.map((link, i) => <a key={i} className="pdf-link" style={box(link.rect)} href={link.url || '#'} title={link.url} draggable={false}
        aria-label={link.url || '문서 안으로 가는 링크'} target={link.url ? '_blank' : undefined} rel={link.url ? 'noopener noreferrer' : undefined}
        onClick={e => { e.preventDefault(); e.stopPropagation(); onLink?.(link) }} />)}
    </div>}
    {children}
  </div>
})

const pointIn = (e: {clientX: number; clientY: number}, el: Element): [number, number] => {
  const r = el.getBoundingClientRect()
  return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)]
}
const spanOf = (from: {x: number; y: number}, [x, y]: [number, number]): Rect => [Math.min(from.x, x), Math.min(from.y, y), Math.abs(x - from.x), Math.abs(y - from.y)]
const readSide = () => { try { const v = localStorage.getItem(SIDE_KEY); return v === null ? null : v === '1' } catch { return null } }
/** Text selected on a page, before it becomes a memo. */
interface Picked { page: number; start: number; quote: string; prefix: string; suffix: string; rects: Rect[] }
/** A found passage: [start, end) of its page's text, and about how far down the page it is. */
interface Hit { page: number; start: number; end: number; y: number }

// How far down its page character `offset` is, from its text item, before the
// page's text is drawn and can be measured.
function heightOf(page: PDFPageProxy, content: TextContent, offset: number) {
  const item = content.items[itemAt(content, offset)]
  if (!item || !('transform' in item)) return 0
  const view = page.getViewport({scale: 1})
  return clamp(view.convertToViewportPoint(item.transform[4], item.transform[5] + (item.height || 0))[1] / view.height)
}
// The point under the pointer: its page, where on that page, and where in the view.
function anchorAt(container: HTMLElement, clientX: number, clientY: number) {
  const r = container.getBoundingClientRect(), x = clientX - r.left, y = clientY - r.top
  const nodes = [...container.querySelectorAll<HTMLElement>('.pdf-page')]
  const target = nodes[pageAt(nodes.map(n => n.offsetTop), container.scrollTop + y, 0, Infinity)]
  if (!target) return null
  return {page: Number(target.dataset.page), x, y,
    fx: (container.scrollLeft + x - target.offsetLeft) / target.offsetWidth, fy: (container.scrollTop + y - target.offsetTop) / target.offsetHeight}
}

/** Writes a memo where it is on the page; every keystroke shows and saves. */
function MemoEditor({ memo, label, onText, onDelete, onClose }: { memo: PdfMemo; label: string; onText: (text: string) => void; onDelete: () => void; onClose: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { ref.current?.focus({preventScroll: true}) }, [memo.id])
  const last = memo.rects[memo.rects.length - 1] || [0, 0, 0, 0]
  return <div className="pdf-memo-editor" style={{left: `max(0px, min(${percent(last[0])}, calc(100% - 268px)))`, top: `calc(${percent(last[1] + last[3])} + 6px)`}}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <textarea ref={ref} value={memo.text} rows={3} placeholder={memo.kind === 'area' ? '이 영역에 대한 메모' : '이 문장에 대한 메모'}
      onChange={e => onText(e.target.value)}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing)) { e.preventDefault(); onClose() }
      }} />
    <div className="pdf-memo-editor-bar"><span>{label} · 적는 대로 저장됩니다</span><button onClick={onDelete}>삭제</button><button onClick={onClose}>닫기</button></div>
  </div>
}

/** A note the file carries, opened where it is on the page: read, not changed. */
function NoteCard({ note, onClose }: { note: PdfNote; onClose: () => void }) {
  const at = note.marks[note.marks.length - 1] || note.icons[0] || [0, 0, 0, 0]
  return <div className="pdf-note-card" role="note" style={{left: `max(0px, min(${percent(at[0])}, calc(100% - 328px)))`, top: `calc(${percent(at[1] + at[3])} + 6px)`}}
    onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <div className="pdf-note-card-head"><span>{note.author || '파일의 주석'}</span><button onClick={onClose}>닫기</button></div>
    <p>{note.text}</p>
  </div>
}

/** 찾기, in the PDF's toolbar row: Enter / Shift+Enter go through the hits, Esc closes. */
function FindBar({ input, query, count, canStep, onQuery, onStep, onClose }: {
  input: RefObject<HTMLInputElement | null>; query: string; count: string; canStep: boolean
  onQuery: (query: string) => void; onStep: (by: number) => void; onClose: () => void
}) {
  return <span className="doc-group pdf-find" role="search" aria-label="PDF에서 찾기">
    <input ref={input} className="pdf-find-input" value={query} placeholder="찾기" aria-label="PDF에서 찾을 말" spellCheck={false}
      onChange={e => onQuery(e.target.value)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter') { e.preventDefault(); onStep(e.shiftKey ? -1 : 1) }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose() }
      }}/>
    <span className="pdf-find-count" aria-live="polite">{count}</span>
    <IconTool icon="chevron-up" label="이전 (Shift+Enter)" disabled={!canStep} onClick={() => onStep(-1)}/>
    <IconTool icon="chevron-down" label="다음 (Enter)" disabled={!canStep} onClick={() => onStep(1)}/>
    <IconTool icon="close" label="찾기 닫기 (Esc)" onClick={onClose}/>
  </span>
}

// The file a viewer shows, when it is one on this server.
const fileOf = (url: string) => {
  try { const u = new URL(url, location.href); return u.pathname === '/api/file-raw' ? u.searchParams.get('path') || undefined : undefined }
  catch { return undefined }
}

export function PdfViewer({ url, path, viewState, onViewChange, onPick, show, onPages, mark, toolbar }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState(() => peekPdf(url) ? '' : 'PDF 불러오는 중…')
  const [error, setError] = useState('')
  const [pages, setPages] = useState<PDFPageProxy[]>(() => peekPdf(url)?.pages || [])
  const pagesRef = useRef(pages); pagesRef.current = pages
  const docRef = useRef<PDFDocumentProxy | undefined>(peekPdf(url)?.document)
  const [zoom, setZoom] = useState(viewState?.zoom || 1)
  const zoomRef = useRef(zoom); zoomRef.current = zoom
  const [currentPage, setCurrentPage] = useState(viewState?.page || 1)
  const currentRef = useRef(viewState?.page || 1)
  const offsetRef = useRef(viewState?.pageOffset || 0)
  const leftRef = useRef(viewState?.pdfScrollLeft || 0)
  const restoring = useRef(true)
  const [width, setWidth] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)
  // The version on screen. A copy kept from an earlier visit may be older than
  // the file, so the disk is compared with it, not with its first look.
  const shownRef = useRef(peekPdf(url)?.signature)
  const viewChange = useRef(onViewChange); viewChange.current = onViewChange
  // The lease of the pages on screen. A file changed on disk keeps it until the
  // new version is read, so the reader goes on seeing the old pages meanwhile.
  const onScreen = useRef<{release(): void} | null>(null)
  useEffect(() => () => { onScreen.current?.release(); onScreen.current = null }, [])
  useEffect(() => {
    let cancelled = false
    const lease = acquirePdf(url, reloadKey > 0)
    const keep = reloadKey > 0 && !!onScreen.current && pagesRef.current.length > 0
    if (!keep) {
      onScreen.current?.release(); onScreen.current = lease
      const cached = reloadKey ? undefined : peekPdf(url)
      shownRef.current = cached?.signature; docRef.current = cached?.document
      restoring.current = !cached
      setPages(cached?.pages || []); setError(''); setStatus(cached ? '' : 'PDF 불러오는 중…')
    }
    const settle = () => { if (keep) { onScreen.current?.release(); onScreen.current = lease } }
    lease.ready.then(result => {
      if (cancelled) return
      settle()
      shownRef.current = result.signature; docRef.current = result.document
      currentRef.current = Math.max(1, Math.min(result.pages.length, currentRef.current))
      setCurrentPage(currentRef.current)
      setPages(result.pages); setStatus('')
    }).catch(error => {
      if (cancelled) return
      settle(); setPages([])
      setError(error instanceof Error ? error.message : String(error)); setStatus('')
    })
    return () => { cancelled = true; if (onScreen.current !== lease) lease.release() }
  }, [url, reloadKey])
  // The file changed on disk (a recompiled PDF): reload, keeping the page.
  const file = path || fileOf(url)
  const changes = useFileChanges(fileOf(url), () => shownRef.current)
  useEffect(() => { if (changes) setReloadKey(k => k + 1) }, [changes])
  const pagesSeen = useRef(onPages); pagesSeen.current = onPages
  useEffect(() => { pagesSeen.current?.(pages) }, [pages])
  // A spot shown for the source beside it: scrolled to a third of the way down and
  // marked until the next one. A PDF read again (recompiled) drops it: things moved.
  const [flash, setFlash] = useState<{page: number; rects: Rect[]; seq: number} | null>(null)
  const shownSeq = useRef(0)
  useEffect(() => {
    if (show && shownSeq.current === show.seq) { setFlash(null); return }
    const page = show && pages[show.page - 1], container = containerRef.current
    const target = show && container?.querySelector<HTMLElement>(`[data-page="${show.page}"]`)
    if (!show || !page || !container || !target) return
    shownSeq.current = show.seq
    const rects = show.boxes.map(box => toRect(page, box))
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    container.scrollTo({top: target.offsetTop + (rects[0]?.[1] ?? 0) * target.offsetHeight - container.clientHeight / 3, behavior: still ? 'auto' : 'smooth'})
    setFlash({page: show.page, rects, seq: show.seq})
  }, [show?.seq, pages])

  useLayoutEffect(() => {
    const node = containerRef.current
    if (!node) return
    const observer = new ResizeObserver(() => setWidth(node.clientWidth))
    observer.observe(node); setWidth(node.clientWidth)
    return () => observer.disconnect()
  }, [])

  const remember = useCallback(() => {
    viewChange.current?.({page: currentRef.current, zoom, pageOffset: offsetRef.current, pdfScrollLeft: leftRef.current})
  }, [zoom])
  const rememberRef = useRef(remember); rememberRef.current = remember
  // Scrolling tells the tab where it is at most every 200 ms (the pane stores it once scrolling rests).
  const rememberTimer = useRef(0)
  const rememberSoon = useCallback(() => {
    if (!rememberTimer.current) rememberTimer.current = window.setTimeout(() => { rememberTimer.current = 0; rememberRef.current() }, 200)
  }, [])
  useEffect(() => () => { if (rememberTimer.current) { window.clearTimeout(rememberTimer.current); rememberRef.current() } }, [])

  // A page gone to (typed, a link) stays the current one while the view is where
  // the jump left it, even when its top can't come up (the last pages).
  const jumped = useRef<number | null>(null)
  // `y`: a height on the page (a part of it) to bring to the top, a link's destination.
  const goTo = useCallback((value: number, y?: number) => {
    const page = Math.max(1, Math.min(pagesRef.current.length, value))
    const container = containerRef.current
    const target = container?.querySelector<HTMLElement>(`[data-page="${page}"]`)
    if (!target || !container) return
    container.scrollTop = target.offsetTop + (y === undefined ? 0 : y * target.offsetHeight - 8)
    jumped.current = container.scrollTop
    offsetRef.current = Math.max(0, (container.scrollTop - target.offsetTop) / target.offsetHeight)
    currentRef.current = page; setCurrentPage(page)
    rememberRef.current()
  }, [])

  // ← → turn the page, once a zoomed page has no more to show that way; ↑ ↓ scroll,
  // and turn it too where a page (a slide) shows whole.
  useTakeKeys(containerRef, () => containerRef.current?.focus({preventScroll: true}))
  usePageKeys(containerRef, (by, upright) => {
    const container = containerRef.current, to = currentRef.current + by
    const page = container?.querySelector<HTMLElement>(`[data-page="${currentRef.current}"]`)
    if (!container || !page || to < 1 || to > pagesRef.current.length) return false
    if (upright ? page.offsetHeight > container.clientHeight : canScroll(container, by, false)) return false
    goTo(to)
    return true
  })

  // Restore an anchor inside the page, not just the page's top edge. The ratio
  // remains valid after zoom, column resizing and switching workspaces. A zoom
  // at the pointer keeps the point under it instead.
  const anchor = useRef<ReturnType<typeof anchorAt>>(null)
  useLayoutEffect(() => {
    if (!pages.length || !width) return
    const container = containerRef.current, at = anchor.current
    anchor.current = null
    const target = container?.querySelector<HTMLElement>(`[data-page="${at?.page ?? currentRef.current}"]`)
    if (container && target) {
      if (at) {
        container.scrollTop = target.offsetTop + at.fy * target.offsetHeight - at.y
        container.scrollLeft = target.offsetLeft + at.fx * target.offsetWidth - at.x
      } else {
        container.scrollTop = target.offsetTop + offsetRef.current * target.offsetHeight
        container.scrollLeft = leftRef.current
      }
      jumped.current = at ? null : container.scrollTop
    }
    restoring.current = false
    remember()
  }, [pages, zoom, width, remember])

  const onScroll = () => {
    const container = containerRef.current
    if (!container || !pages.length || restoring.current) return
    leftRef.current = container.scrollLeft
    if (jumped.current !== null && Math.abs(container.scrollTop - jumped.current) < 1) { rememberSoon(); return }
    jumped.current = null
    const nodes = [...container.querySelectorAll<HTMLElement>('.pdf-page')]
    const target = nodes[pageAt(nodes.map(node => node.offsetTop), container.scrollTop, container.clientHeight, container.scrollHeight)]
    if (target) {
      const page = Number(target.dataset.page)
      currentRef.current = page; setCurrentPage(page)
      offsetRef.current = Math.max(0, (container.scrollTop - target.offsetTop) / target.offsetHeight)
      rememberSoon()
    }
  }

  // Ctrl+wheel, and a trackpad's pinch (which the browser sends as one), zoom the
  // PDF about the pointer, not the whole app.
  useEffect(() => {
    const node = containerRef.current
    if (!node) return
    let factor = 1, timer = 0, x = 0, y = 0
    const commit = () => {
      timer = 0
      const z = zoomRef.current, next = clampZoom(z * factor)
      factor = 1
      if (Math.abs(next - z) < 0.005) return
      anchor.current = anchorAt(node, x, y)
      setZoom(next)
    }
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return
      e.preventDefault()
      factor *= wheelFactor(e); x = e.clientX; y = e.clientY
      if (!timer) timer = window.setTimeout(commit, 50)
    }
    node.addEventListener('wheel', wheel, {passive: false})
    return () => { node.removeEventListener('wheel', wheel); window.clearTimeout(timer) }
  }, [])

  // A link: a web address opens in a new tab of the browser; one inside the
  // document (contents, \ref, \cite) goes to its place.
  const follow = useCallback(async (link: PdfLink) => {
    if (link.url) { window.open(link.url, '_blank', 'noopener,noreferrer'); return }
    if (link.action) {
      const to = ({NextPage: currentRef.current + 1, PrevPage: currentRef.current - 1, FirstPage: 1, LastPage: pagesRef.current.length} as Record<string, number>)[link.action]
      if (to) goTo(to)
      return
    }
    const doc = docRef.current
    const place = doc ? await destinationOf(doc, link.dest) : null
    const page = place && pagesRef.current[place.index]
    if (!place || !page) return
    const view = page.getViewport({scale: 1})
    goTo(place.index + 1, place.y === null ? undefined : clamp(view.convertToViewportPoint(place.x ?? 0, place.y)[1] / view.height))
  }, [goTo])

  // ── Memos ──
  const ownerKey = useStore(viewerKey)
  const { memos, change } = usePdfMemos(path)
  const memoOn = !!change
  const memosRef = useRef(memos); memosRef.current = memos
  const [open, setOpen] = useState<string | null>(null)
  const [picked, setPicked] = useState<Picked | null>(null)
  const pressingPick = useRef(false)
  const [tool, setTool] = useState<'select' | 'area'>('select')
  const [draft, setDraft] = useState<{page: number; rect: Rect} | null>(null)
  const drawFrom = useRef<{page: number; x: number; y: number} | null>(null)
  const [side, setSide] = useState<boolean | null>(readSide)
  // What the file itself carries (a reviewer's or an agent's comments), by page.
  const notes = usePdfNotes(pages)
  const notesOn = useMemo(() => {
    const on = new Map<number, PdfNote[]>()
    for (const note of notes) on.set(note.page, [...on.get(note.page) || [], note])
    return on
  }, [notes])
  const [openNote, setOpenNote] = useState<string | null>(null)
  useEffect(() => {
    if (!openNote) return
    const outside = (e: Event) => { if (!(e.target as Element | null)?.closest?.('.pdf-note-card')) setOpenNote(null) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenNote(null) }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', key) }
  }, [openNote])
  const layers = useRef(new Map<number, HTMLElement>())
  const [layerTick, setLayerTick] = useState(0)
  const [finding, setFinding] = useState(false)
  const findingRef = useRef(finding); findingRef.current = finding
  const onText = useCallback((page: number, layer: HTMLElement | null) => {
    if (layer) layers.current.set(page, layer); else layers.current.delete(page)
    if (findingRef.current || memosRef.current.some(m => m.kind === 'text')) setLayerTick(t => t + 1)
  }, [])

  // Where each passage is in this PDF. A recompiled PDF moves them, or drops
  // the words altogether (then the memo is listed as not found, maybe fixed).
  const [places, setPlaces] = useState<{pages: PDFPageProxy[]; at: Map<string, Place | null>}>({pages: [], at: new Map()})
  const anchors = memos.filter(m => m.kind === 'text').map(m => `${m.id}:${m.page}:${m.start}`).join('|')
  useEffect(() => {
    if (!pages.length || !anchors) return
    let cancelled = false
    const texts = new Map<number, Promise<string>>()
    const textOf = (n: number) => {
      let text = texts.get(n)
      if (!text) { text = textContentOf(pages[n - 1]).then(pageText); texts.set(n, text) }
      return text
    }
    void (async () => {
      const at = new Map<string, Place | null>(), missing: PdfMemo[] = []
      for (const m of memosRef.current) {
        if (m.kind !== 'text') continue
        const here = m.page <= pages.length ? onItsPage(await textOf(m.page), m) : null
        if (here) at.set(m.id, here); else missing.push(m)
      }
      if (missing.length) {
        const all = await Promise.all(pages.map((_, i) => textOf(i + 1)))
        for (const m of missing) at.set(m.id, locateQuote(m, all))
      }
      if (!cancelled) setPlaces({pages, at})
    })().catch(() => {})
    return () => { cancelled = true }
  }, [pages, anchors])
  const at = places.pages === pages ? places.at : undefined

  // Measure each passage on its page's text once that is shown: a new PDF puts
  // the same words somewhere else, and the memo follows (and is saved there).
  useEffect(() => {
    if (!change || !at) return
    const updates = new Map<string, Partial<PdfMemo>>()
    for (const m of memosRef.current) {
      const place = at.get(m.id)
      const layer = place && layers.current.get(place.page)
      const page = layer?.isConnected ? layer.closest('.pdf-page') : null
      if (!place || !layer || !page) continue
      const rects = roundRects(rangeRects(layer, place.start, place.end, page.getBoundingClientRect()))
      if (!rects.length) continue
      if (place.page !== m.page || place.start !== m.start) {
        // Moved: remember the words around it there, so the next load finds it on its page.
        const text = layer.textContent || ''
        updates.set(m.id, {page: place.page, start: place.start, rects, prefix: text.slice(Math.max(0, place.start - CONTEXT), place.start), suffix: text.slice(place.end, place.end + CONTEXT)})
      } else if (!sameRects(rects, m.rects)) updates.set(m.id, {rects})
    }
    if (updates.size) change(list => list.map(m => updates.has(m.id) ? {...m, ...updates.get(m.id)} : m))
  }, [layerTick, at, change])

  const lost = new Set(memos.filter(m => m.kind === 'text' && at?.get(m.id) === null).map(m => m.id))
  const drawn = (m: PdfMemo) => {
    const place = at?.get(m.id)
    return m.kind === 'area' || place === undefined || (!!place && place.page === m.page && place.start === m.start)
  }
  const ordered = [...inOrder(memos.filter(m => !lost.has(m.id))), ...memos.filter(m => lost.has(m.id))]
  // Memos with something written are numbered; a bare highlight isn't.
  const numbers = new Map(ordered.filter(m => m.text.trim()).map((m, i) => [m.id, i + 1]))
  const byPage = new Map<number, PdfMemo[]>()
  for (const m of ordered) if (drawn(m) && !lost.has(m.id)) byPage.set(m.page, [...byPage.get(m.page) || [], m])

  // A selection in a page's text offers 형광펜 / 메모 once the mouse is released
  // (a phone's selection handles change it without one).
  useEffect(() => {
    if (!memoOn) return
    let timer = 0, down = false
    const check = () => {
      if (pressingPick.current) return
      const container = containerRef.current
      const selection = document.getSelection()
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null
      const from = range && (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)
      const layer = from?.closest<HTMLElement>('.textLayer')
      const page = layer?.closest<HTMLElement>('.pdf-page')
      if (!range || range.collapsed || !container || !layer || !page || !container.contains(layer)) { setPicked(null); return }
      const text = layer.textContent || ''
      const start = offsetIn(layer, range.startContainer, range.startOffset)
      // A selection that runs on into the next page keeps this page's part.
      const end = layer.contains(range.endContainer) ? offsetIn(layer, range.endContainer, range.endOffset) : text.length
      const quote = end > start ? readText(layer, start, end).trim() : ''
      const rects = quote ? roundRects(rangeRects(layer, start, end, page.getBoundingClientRect())) : []
      if (!rects.length) { setPicked(null); return }
      setPicked({page: Number(page.dataset.page), start, quote, prefix: text.slice(Math.max(0, start - CONTEXT), start), suffix: text.slice(end, end + CONTEXT), rects})
    }
    const soon = () => { window.clearTimeout(timer); if (!down) timer = window.setTimeout(check, 150) }
    const press = () => { down = true }
    const release = () => {
      down = false
      if (pressingPick.current) window.setTimeout(() => { pressingPick.current = false }, 0)
      soon()
    }
    document.addEventListener('selectionchange', soon)
    document.addEventListener('pointerdown', press)
    document.addEventListener('pointerup', release)
    document.addEventListener('pointercancel', release)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('selectionchange', soon)
      document.removeEventListener('pointerdown', press)
      document.removeEventListener('pointerup', release)
      document.removeEventListener('pointercancel', release)
    }
  }, [memoOn])

  const add = (write: boolean) => {
    pressingPick.current = false
    if (!picked || !change) return
    const memo: PdfMemo = {id: newMemoId(), kind: 'text', page: picked.page, rects: picked.rects, text: '', quote: picked.quote,
      prefix: picked.prefix, suffix: picked.suffix, start: picked.start, created: Date.now()}
    change(list => [...list, memo], true)
    document.getSelection()?.removeAllRanges()
    setPicked(null)
    if (write) setOpen(memo.id)
  }
  const write = (id: string, text: string) => change?.(list => list.map(m => m.id === id ? {...m, text} : m))
  const remove = (id: string) => {
    change?.(list => list.filter(m => m.id !== id), true)
    setOpen(current => current === id ? null : current)
  }
  // What went into the chat has been asked: it leaves the list, and a highlight with nothing written stays.
  const clearAsked = () => {
    const asked = new Set(numbers.keys())
    change?.(list => list.filter(m => !asked.has(m.id)), true)
    setOpen(current => current && asked.has(current) ? null : current)
  }
  // Closing keeps a passage as a highlight; an area with nothing written goes.
  const close = useCallback((id: string) => {
    setOpen(current => current === id ? null : current)
    const memo = memosRef.current.find(m => m.id === id)
    if (memo?.kind === 'area' && !memo.text.trim()) change?.(list => list.filter(m => m.id !== id), true)
  }, [change])
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => { if (!(e.target as Element | null)?.closest?.('.pdf-memo-editor')) close(open) }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open, close])
  useEffect(() => {
    if (tool !== 'area') return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setTool('select'); setDraft(null); drawFrom.current = null } }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [tool])

  // ▭ draws an area (a figure, an equation, a scanned page); otherwise a click
  // on a highlight or an area opens its memo, one on a note of the file's opens
  // that, and one elsewhere is a pick (`onPick`). A click that only closed a memo
  // or a note is neither. The same handlers
  // serve every page (it reads its number), so a page doesn't render for them.
  const pickRef = useRef(onPick); pickRef.current = onPick
  const closingMemo = useRef(false)
  const live = useRef({byPage, open, change, notesOn, openNote}); live.current = {byPage, open, change, notesOn, openNote}
  const events = useMemo<PageEvents>(() => {
    const pageOf = (e: {currentTarget: HTMLElement}) => Number(e.currentTarget.dataset.page)
    if (memoOn && tool === 'area') return {
      onPointerDown: e => {
        if (e.button !== 0 || (e.target as Element).closest('.pdf-memo-editor, .pdf-memo-badge, .pdf-note-card, .pdf-note-at')) return
        e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId)
        const [x, y] = pointIn(e, e.currentTarget), n = pageOf(e)
        drawFrom.current = {page: n, x, y}; setDraft({page: n, rect: [x, y, 0, 0]})
      },
      onPointerMove: e => {
        const from = drawFrom.current
        if (from?.page === pageOf(e)) setDraft({page: from.page, rect: spanOf(from, pointIn(e, e.currentTarget))})
      },
      onPointerUp: e => {
        const from = drawFrom.current, n = pageOf(e), changeMemos = live.current.change
        drawFrom.current = null; setDraft(null)
        if (from?.page !== n || !changeMemos) return
        const [rect] = roundRects([spanOf(from, pointIn(e, e.currentTarget))])
        if (rect[2] < 0.01 || rect[3] < 0.006) return
        const memo: PdfMemo = {id: newMemoId(), kind: 'area', page: n, rects: [rect], text: '', created: Date.now()}
        changeMemos(list => [...list, memo], true)
        setTool('select'); setOpen(memo.id)
      },
      onPointerCancel: () => { drawFrom.current = null; setDraft(null) },
    }
    return {
      onPointerDown: () => { closingMemo.current = live.current.open !== null || live.current.openNote !== null },
      onClick: e => {
        if ((e.target as Element).closest('.pdf-memo-editor, .pdf-pick, .pdf-memo-badge, .pdf-link, .pdf-note-card, .pdf-note-at') || !document.getSelection()?.isCollapsed) return
        const n = pageOf(e), [x, y] = pointIn(e, e.currentTarget), pad = 0.003
        const under = (rects: Rect[]) => rects.some(r => x >= r[0] - pad && x <= r[0] + r[2] + pad && y >= r[1] - pad && y <= r[1] + r[3] + pad)
        const hit = [...live.current.byPage.get(n) || []].reverse().find(m => under(m.rects))
        if (hit) { setOpen(hit.id); return }
        const note = live.current.notesOn.get(n)?.find(note => under(rectsOf(note)))
        if (note) { setOpenNote(note.id); return }
        const page = pagesRef.current[n - 1]
        if (pickRef.current && !closingMemo.current && page) pickRef.current(n, ...toPoints(page, x, y))
      },
    }
  }, [memoOn, tool])

  const reveal = (m: PdfMemo) => {
    const container = containerRef.current
    const page = container?.querySelector<HTMLElement>(`[data-page="${m.page}"]`)
    if (!container || !page || lost.has(m.id)) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    container.scrollTo({top: page.offsetTop + (m.rects[0]?.[1] ?? 0) * page.offsetHeight - container.clientHeight / 3, behavior: still ? 'auto' : 'smooth'})
    setOpen(m.id)
  }
  const revealNote = (note: PdfNote) => {
    const container = containerRef.current
    const page = container?.querySelector<HTMLElement>(`[data-page="${note.page}"]`)
    if (!container || !page) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    container.scrollTo({top: page.offsetTop + (rectsOf(note)[0]?.[1] ?? 0) * page.offsetHeight - container.clientHeight / 3, behavior: still ? 'auto' : 'smooth'})
    setOpenNote(note.id)
  }
  // The list opens by itself for a file that has memos or carries notes, until the reader closes it.
  const showSide = (memoOn || notes.length > 0) && (side ?? (memos.length > 0 || notes.length > 0))
  const listed = [memoOn ? `메모 ${memos.length}` : '', notes.length ? `주석 ${notes.length}` : ''].filter(Boolean).join(' · ')
  const toggleSide = () => {
    setSide(!showSide)
    try { localStorage.setItem(SIDE_KEY, showSide ? '0' : '1') } catch {}
  }
  const label = (m: PdfMemo) => numbers.has(m.id) ? `메모 ${numbers.get(m.id)}` : '새 메모'

  // ── Find (Ctrl+F) ──
  // Every page's text is searched (pdf.js reads it once per page); a hit is
  // marked once its page's text is drawn, and measured there like a memo.
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Hit[] | null>([])   // null: still reading the pages
  const [hit, setHit] = useState(0)
  const [hitRects, setHitRects] = useState<Map<number, Rect[]>>(() => new Map())
  const hitsRef = useRef(hits); hitsRef.current = hits
  const hitRectsRef = useRef(hitRects); hitRectsRef.current = hitRects
  const findInput = useRef<HTMLInputElement>(null)
  const [findFocus, setFindFocus] = useState(0)
  useEffect(() => { if (findFocus) { findInput.current?.focus(); findInput.current?.select() } }, [findFocus])
  const openFind = () => { setFinding(true); setFindFocus(n => n + 1) }
  const closeFind = () => { setFinding(false); containerRef.current?.focus({preventScroll: true}) }
  const showHit = useCallback((i: number) => {
    const found = hitsRef.current?.[i], container = containerRef.current
    const target = found && container?.querySelector<HTMLElement>(`[data-page="${found.page}"]`)
    if (!found || !container || !target) return
    const r = hitRectsRef.current.get(i)?.[0]
    container.scrollTop = target.offsetTop + (r ? r[1] : found.y) * target.offsetHeight - container.clientHeight / 3
    if (r) {
      const left = target.offsetLeft + r[0] * target.offsetWidth
      if (left < container.scrollLeft || left + r[2] * target.offsetWidth > container.scrollLeft + container.clientWidth) container.scrollLeft = left - container.clientWidth / 3
    }
  }, [])
  const wanted = finding ? searchQuery(query) : ''
  useEffect(() => {
    setHitRects(new Map())
    if (!wanted || !pages.length) { setHits([]); return }
    let cancelled = false
    setHits(null)
    const timer = window.setTimeout(() => void (async () => {
      const texts = pages.map(page => searchableOf(page))   // all asked at once, read in order
      const found: Hit[] = []
      for (let i = 0; i < pages.length && found.length < MAX_HITS; i++) {
        const {content, text} = await texts[i]
        if (cancelled) return
        for (const [start, end] of findIn(text, wanted, MAX_HITS - found.length))
          found.push({page: i + 1, start, end, y: heightOf(pages[i], content, start)})
      }
      // The first hit from the page being read on, as a browser's find does.
      const from = Math.max(0, found.findIndex(h => h.page >= currentRef.current))
      hitsRef.current = found
      setHits(found); setHit(from); showHit(from)
    })().catch(() => { if (!cancelled) setHits([]) }), 150)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [wanted, pages, showHit])
  useEffect(() => {
    if (!hits?.length) return
    let measured: Map<number, Rect[]> | null = null
    hits.forEach((h, i) => {
      if (hitRects.has(i)) return
      const layer = layers.current.get(h.page)
      const page = layer?.isConnected ? layer.closest('.pdf-page') : null
      const rects = layer && page ? rangeRects(layer, h.start, h.end, page.getBoundingClientRect()) : []
      if (rects.length) (measured ??= new Map(hitRects)).set(i, rects)
    })
    if (measured) setHitRects(measured)
  }, [hits, hitRects, layerTick])
  const step = (by: number) => {
    const n = hits?.length
    if (!n) return
    const next = (Math.min(hit, n - 1) + by + n) % n
    setHit(next); showHit(next)
  }
  const hitsOn = new Map<number, {i: number; rects: Rect[]}[]>()
  hits?.forEach((h, i) => { const rects = hitRects.get(i); if (rects) hitsOn.set(h.page, [...hitsOn.get(h.page) || [], {i, rects}]) })
  const findCount = !wanted ? '' : hits === null ? '…' : !hits.length ? '없음'
    : `${Math.min(hit, hits.length - 1) + 1} / ${hits.length}${hits.length >= MAX_HITS ? '+' : ''}`

  // The same controls as every file's toolbar: in the toolbar of the page this
  // PDF is part of (a LaTeX source's), or in a toolbar of its own.
  const controls = pages.length > 0 && <>
    {tool === 'area' && <span className="doc-note">메모할 곳에 네모를 그리세요 · Esc 취소</span>}
    <PageControl page={currentPage} count={pages.length} onGo={goTo}/>
    <ZoomControl zoom={zoom} onOut={() => setZoom(z => [...ZOOM_LEVELS].reverse().find(v => v < z - 0.001) || z)} onIn={() => setZoom(z => ZOOM_LEVELS.find(v => v > z + 0.001) || z)}
      onReset={() => setZoom(1)} resetTitle="폭에 맞추기"/>
    {finding
      ? <FindBar input={findInput} query={query} count={findCount} canStep={!!hits?.length} onQuery={setQuery} onStep={step} onClose={closeFind}/>
      : <IconTool icon="search" label="찾기 (Ctrl+F)" onClick={openFind}/>}
    <IconTool icon="refresh" label="다시 불러오기 (페이지 유지)" onClick={() => setReloadKey(k => k + 1)}/>
    {memoOn && <IconTool icon="area" label="영역 메모: 그림이나 수식 위에 네모를 그려 메모합니다" aria-pressed={tool === 'area'}
      onClick={() => { setTool(t => t === 'area' ? 'select' : 'area'); setDraft(null) }}/>}
    {listed && <button type="button" className="doc-tool" aria-pressed={showSide} onClick={toggleSide}
      title={notes.length ? '내 메모와 이 파일에 들어 있는 주석의 목록' : '메모 목록'}>{listed}</button>}
  </>

  // Ctrl+F (⌘F) while the PDF has the keyboard opens 찾기, or goes back to it.
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === 'f' || e.code === 'KeyF')) { e.preventDefault(); e.stopPropagation(); openFind() }
    else if (e.key === 'Escape' && finding && !e.defaultPrevented) closeFind()
  }

  return <div className="pdf-container" data-pdf-url={url} onKeyDown={onKey}>
    {status && <div className="fp-loading" style={{padding:30}}><div className="spinner" /><span>{status}</span></div>}
    {error && <div className="fv-pdf-fallback"><p>{error}</p><div className="pdf-error-actions">
      <button className="btn btn-primary" onClick={() => setReloadKey(k => k + 1)}>다시 불러오기</button>
      {file && <button className="btn" onClick={() => downloadFile(file)}>내려받기</button>}
    </div></div>}
    {toolbar ? controls && createPortal(controls, toolbar)
      : controls && <div className="doc-toolbar">{mark}{controls}</div>}
    <div className="pdf-reading-area">
    <div ref={containerRef} tabIndex={-1} className={`pdf-pages${tool === 'area' ? ' drawing' : ''}`} onScroll={onScroll}>
      {pages.map(page => {
        const n = page.pageNumber, here = byPage.get(n) || [], found = hitsOn.get(n), noted = notesOn.get(n)
        const editing = here.find(m => m.id === open), reading = noted?.find(note => note.id === openNote)
        const marked = here.length > 0 || draft?.page === n || flash?.page === n || !!found || !!reading
        const own = here.some(m => numbers.has(m.id)) || picked?.page === n || !!editing || !!noted
        return <PdfPage key={`${url}:${n}`} page={page} width={width} zoom={zoom} root={containerRef} onText={onText} onLink={follow} events={events}
          marks={marked ? <div className="pdf-marks">
            {here.map(m => m.rects.map((r, i) => <div key={`${m.id}:${i}`} className={`pdf-mark pdf-mark-${m.kind}${open === m.id ? ' active' : ''}`} style={box(r)} />))}
            {reading && rectsOf(reading).map((r, i) => <div key={`note:${i}`} className="pdf-mark pdf-mark-note" style={box(r)} />)}
            {draft?.page === n && <div className="pdf-mark pdf-mark-area drawing" style={box(draft.rect)} />}
            {flash?.page === n && flash.rects.map((r, i) => <div key={`flash:${flash.seq}:${i}`} className="pdf-mark pdf-flash" style={box(r)} />)}
            {found?.map(({i, rects}) => rects.map((r, j) => <div key={`hit:${i}:${j}`} className={`pdf-mark pdf-hit${i === hit ? ' current' : ''}`} style={box(r)} />))}
          </div> : null}>
          {own ? <>
            {here.map(m => {
              const number = numbers.get(m.id), r = m.rects[0]
              return number && r ? <button key={m.id} className="pdf-memo-badge" data-text={m.text} aria-label={`메모 ${number}: ${m.text}`}
                style={{left: percent(Math.min(r[0] + r[2], 0.985)), top: percent(r[1])}} onClick={e => { e.stopPropagation(); setOpen(m.id) }}>{number}</button> : null
            })}
            {/* A note's own icon is drawn with the page: a button over it, or a badge where it has none. */}
            {noted?.map(note => note.icons.length
              ? note.icons.map((r, i) => <button key={`${note.id}:${i}`} className="pdf-note-at pdf-note-icon" style={box(r)} data-text={note.text}
                  aria-label={`주석: ${note.text}`} onClick={e => { e.stopPropagation(); setOpenNote(note.id) }}/>)
              : note.marks[0] && <button key={note.id} className="pdf-note-at pdf-note-badge" data-text={note.text} aria-label={`주석: ${note.text}`}
                  style={{left: percent(Math.min(note.marks[0][0] + note.marks[0][2], 0.985)), top: percent(note.marks[0][1])}}
                  onClick={e => { e.stopPropagation(); setOpenNote(note.id) }}><WorkbenchIcon name="note"/></button>)}
            {picked?.page === n && (() => {
              const r = picked.rects[picked.rects.length - 1]
              return <div className="pdf-pick" style={{left: `max(0px, min(calc(${percent(r[0] + r[2])} - 64px), calc(100% - 132px)))`, top: `calc(${percent(r[1] + r[3])} + 4px)`}}
                onPointerDown={e => { e.preventDefault(); e.stopPropagation(); pressingPick.current = true }} onClick={e => e.stopPropagation()}>
                <button onClick={() => add(false)}>형광펜</button>
                <button onClick={() => add(true)}>메모</button>
              </div>
            })()}
            {editing && <MemoEditor memo={editing} label={label(editing)} onText={text => write(editing.id, text)} onDelete={() => remove(editing.id)} onClose={() => close(editing.id)} />}
            {reading && <NoteCard note={reading} onClose={() => setOpenNote(null)} />}
          </> : undefined}
        </PdfPage>
      })}
    </div>
    {showSide && <aside className="pdf-memo-side" aria-label="PDF 메모">
      <div className="pdf-memo-side-head"><b>{listed}</b><button onClick={toggleSide} title="메모 목록 닫기" aria-label="메모 목록 닫기">×</button></div>
      {numbers.size > 0 && path && <div className="pdf-memo-chat"><MemoChatButton ownerKey={ownerKey} count={numbers.size} compose={() => chatMessage(path, ordered, lost)} onPut={clearAsked} /></div>}
      {memoOn && !memos.length && !notes.length && <p className="pdf-memo-hint">글을 드래그해 고르면 형광펜이나 메모를 달 수 있습니다. 그림이나 수식은 ▭ 를 누르고 네모를 그리세요.</p>}
      <ol className="pdf-memo-cards">
        {ordered.map(m => {
          const number = numbers.get(m.id), gone = lost.has(m.id)
          return <li key={m.id} className={`pdf-memo-card${open === m.id ? ' active' : ''}${gone ? ' lost' : ''}`} onClick={() => reveal(m)}>
            <div className="pdf-memo-card-head">
              {number ? <span className="pdf-memo-num">{number}</span> : <span className="pdf-memo-chip">형광펜</span>}
              <span>p.{m.page}{m.kind === 'area' ? ' · 영역' : ''}</span>
              {gone && <span className="pdf-memo-lost" title="PDF가 바뀌어 이 문장을 찾지 못했습니다. 고쳐졌을 수 있습니다.">찾지 못함</span>}
              <button className="pdf-memo-del" onClick={e => { e.stopPropagation(); remove(m.id) }} title="삭제" aria-label="메모 삭제">×</button>
            </div>
            {m.quote && <q>{m.quote}</q>}
            {m.text.trim() && <p>{m.text}</p>}
          </li>
        })}
        {notes.length > 0 && <li className="pdf-note-section">이 파일에 들어 있는 주석</li>}
        {notes.map(note => <li key={note.id} className={`pdf-memo-card pdf-note-item${openNote === note.id ? ' active' : ''}`} onClick={() => revealNote(note)}>
          <div className="pdf-memo-card-head"><span className="pdf-note-chip">주석</span><span>p.{note.page}</span>{note.author && <span className="pdf-note-author">{note.author}</span>}</div>
          <p>{note.text}</p>
        </li>)}
      </ol>
    </aside>}
    </div>
  </div>
}
