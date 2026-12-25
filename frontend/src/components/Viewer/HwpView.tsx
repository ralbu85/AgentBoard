import {lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import DOMPurify from 'dompurify'
import type {ViewerTab} from '../../store'
import {kindOfTab} from '../../fileKinds'
import {KindMark} from '../KindMark'
import {canScroll, usePageKeys, useTakeKeys} from './pageKeys'
import {IconTool, PageControl, ZoomControl} from './ToolbarControls'
import {DocumentBanner, ModeSwitch, SaveBadge, useDocMode, type DocMode} from './DocSurface'
import {useDocumentFile} from './documentFile'
import {wasmBytes} from './rhwpWasm'

const HwpStudio = lazy(() => import('./HwpStudio'))

/** A Hangul document (.hwp, .hwpx). 보기 draws it in the page with rhwp, the
 *  engine IeumOffice uses (Rust compiled to WebAssembly): each page is an SVG
 *  whose text can be selected and found, drawn as it comes near the view. 편집
 *  is rhwp's own editor (HwpStudio). The engine loads only when a Hangul file
 *  opens. */

type Rhwp = typeof import('@rhwp/core')
type Doc = InstanceType<Rhwp['HwpDocument']>
let engine: Promise<Rhwp> | null = null
const ZOOM_LEVELS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 2, 3]
const AHEAD = '1200px'   // pages drawn this far outside the view
let documents = 0        // each open document names its pages' ids apart

const loadEngine = () => engine ||= (async () => {
  const [rhwp, wasm] = await Promise.all([import('@rhwp/core'), import('@rhwp/core/rhwp_bg.wasm?url')])
  // Its layout measures text as this browser draws it (required before init).
  let ctx: CanvasRenderingContext2D | null = null, font = ''
  ;(globalThis as {measureTextWidth?: (font: string, text: string) => number}).measureTextWidth = (f, text) => {
    ctx ||= document.createElement('canvas').getContext('2d')
    if (!ctx) return text.length * 8
    if (f !== font) { ctx.font = f; font = f }
    return ctx.measureText(text).width
  }
  await rhwp.default({module_or_path: await wasmBytes(wasm.default)})
  return rhwp
})().catch(e => { engine = null; throw e })

/** A page's SVG, sanitized, its ids made its own: every page names its clip paths clip0, clip1…, and in one page the first would win. */
export function pageNode(svg: string, prefix: string) {
  const frag = DOMPurify.sanitize(svg, {USE_PROFILES: {svg: true, svgFilters: true}, RETURN_DOM_FRAGMENT: true}) as unknown as DocumentFragment
  const ref = (value: string) => value.replace(/url\(#([^)]+)\)/g, `url(#${prefix}$1)`)
  for (const el of frag.querySelectorAll('*')) {
    if (el.id) el.id = prefix + el.id
    for (const attr of ['clip-path', 'mask', 'fill', 'stroke', 'filter', 'style']) {
      const value = el.getAttribute(attr)
      if (value?.includes('url(#')) el.setAttribute(attr, ref(value))
    }
    for (const attr of ['href', 'xlink:href']) {
      const value = el.getAttribute(attr)
      if (value?.startsWith('#')) el.setAttribute(attr, '#' + prefix + value.slice(1))
    }
  }
  return frag
}

/** A Hangul tab: 보기 draws its pages here; 편집 opens rhwp's own editor
 *  (HwpStudio). Both read the file through `useDocumentFile`, which writes the
 *  editor's work back. `fallback`: another way to show the file (LibreOffice's
 *  PDF of an .hwp), offered when rhwp can't draw it. */
export function HwpView({tab, fallback}: {tab: ViewerTab; fallback?: () => ReactNode}) {
  const writable = tab.path.startsWith('/')
  const [mode, setMode] = useDocMode('hwp', ['view', 'edit'])
  const editing = writable && mode === 'edit'
  // Exporting a Hangul document serializes all of it: wait for a longer pause in the typing.
  const doc = useDocumentFile(tab, {writable, idle: 2500})
  const [other, setOther] = useState(false)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const change = async (next: DocMode) => {
    if (next === mode) return
    // 보기 draws the file: what 편집 holds goes there first.
    if (editing) {
      const res = await doc.save()
      if (!res.ok && !window.confirm(`저장하지 못했습니다: ${res.error || ''}\n고친 내용을 두고 보기로 바꿀까요?`)) return
    }
    setMode(next)
  }

  if (other && fallback) return <>{fallback()}</>
  return <div className="hwp-view">
    <div className="doc-toolbar">
      <KindMark kind={kindOfTab(tab)}/>
      {writable && <ModeSwitch modes={['view', 'edit']} mode={editing ? 'edit' : 'view'} onChange={m => void change(m)} titles={HWP_TITLES}/>}
      <div className="doc-extras" ref={setSlot}/>
      {!editing && <span className="doc-note" title="이음오피스가 쓰는 오픈소스 한글 엔진 rhwp로 그립니다. 글꼴이 없으면 비슷한 글꼴로 대신합니다">rhwp</span>}
      {doc.backup && <span className="doc-note" title={`처음 저장하기 전의 파일을 여기 두었습니다: ${doc.backup}`}>원본 보관됨</span>}
      {writable && <SaveBadge state={doc.state} error={doc.error}/>}
    </div>
    <DocumentBanner doc={doc}/>
    {doc.loadError ? <div className="viewer-empty">{doc.loadError}</div>
      : !doc.file ? <div className="viewer-empty">한글 문서를 읽는 중…</div>
      : editing ? <Suspense fallback={<div className="viewer-empty">한글 편집기를 불러오는 중…</div>}><HwpStudio doc={doc} name={tab.name}/></Suspense>
      : <HwpPages bytes={doc.file.bytes} slot={slot} onReload={doc.reread}
        other={fallback ? () => setOther(true) : undefined}/>}
  </div>
}

const HWP_TITLES: Partial<Record<DocMode, string>> = {
  view: '쪽 모양 그대로 읽습니다',
  edit: 'rhwp 편집기(이음오피스가 쓰는 것)로 고칩니다. 고친 내용은 잠시 뒤 저장되고, 처음 저장할 때 원본을 따로 보관합니다',
}

/** The document's pages, drawn as they come near the view; its tools go in the toolbar (`slot`).
 *  A new version of the file replaces the pages in place, keeping the zoom and the scroll. */
function HwpPages({bytes, slot, onReload, other}: {bytes: Uint8Array; slot: HTMLElement | null; onReload: () => void; other?: () => void}) {
  const [doc, setDoc] = useState<{hwp: Doc; pages: {w: number; h: number}[]; prefix: string} | {error: string} | null>(null)
  const [zoom, setZoom] = useState(1)   // 1: the widest page fits the pane
  const [width, setWidth] = useState(0)
  const [page, setPage] = useState(1)
  const scroller = useRef<HTMLDivElement>(null)
  const [queue] = useState(() => drawQueue(scroller))
  useEffect(() => () => queue.stop(), [queue])

  useEffect(() => {
    let alive = true, hwp: Doc | null = null
    void (async () => {
      try {
        const rhwp = await loadEngine()
        hwp = new rhwp.HwpDocument(bytes)
        const pages = Array.from({length: hwp.pageCount()}, (_, i) => {
          const info = JSON.parse(hwp!.getPageInfo(i))
          return {w: Number(info.width) || 794, h: Number(info.height) || 1123}
        })
        if (alive) setDoc({hwp, pages, prefix: `hwp${++documents}-`})
        else hwp.free()
      } catch {
        hwp?.free()
        if (alive) setDoc({error: '이 한글 문서를 그리지 못했습니다. 내려받아 한글이나 이음오피스에서 열어 주세요.'})
      }
    })()
    return () => { alive = false }
  }, [bytes])
  // The document in view is freed once another replaces it or the tab closes.
  useEffect(() => () => { if (doc && 'hwp' in doc) doc.hwp.free() }, [doc])

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const fit = new ResizeObserver(() => setWidth(el.clientWidth))
    fit.observe(el)
    return () => fit.disconnect()
  }, [doc])

  const ready = doc && 'hwp' in doc ? doc : null
  const widest = ready ? Math.max(...ready.pages.map(p => p.w)) : 1
  const scale = Math.max(0.1, (width - 32) / widest) * zoom
  // A page gone to stays the current one while the view is where the jump left it,
  // even when its top can't come up (the last pages).
  const jumped = useRef<number | null>(null)
  const onScroll = () => {
    const el = scroller.current
    if (!el || !ready) return
    if (jumped.current !== null && Math.abs(el.scrollTop - jumped.current) < 1) return
    jumped.current = null
    const top = el.getBoundingClientRect().top + el.clientHeight * 0.3
    const shown = [...el.querySelectorAll<HTMLElement>('.hwp-page')]
    let at = 0
    shown.forEach((p, i) => { if (p.getBoundingClientRect().top <= top) at = i })
    // At the end the last page is current, however short it is.
    setPage((el.scrollTop + el.clientHeight >= el.scrollHeight - 2 ? shown.length - 1 : at) + 1)
  }
  const goTo = (value: number) => {
    const el = scroller.current, n = Math.min(Math.max(value, 1), ready?.pages.length || 1)
    const target = el?.querySelectorAll<HTMLElement>('.hwp-page')[n - 1]
    if (!el || !target) return
    target.scrollIntoView({block: 'start'})
    jumped.current = el.scrollTop
    setPage(n)
  }
  // The arrows turn pages as in the PDF viewer.
  useTakeKeys(scroller, () => scroller.current?.focus({preventScroll: true}), !!ready)
  usePageKeys(scroller, (by, upright) => {
    const el = scroller.current, now = Math.min(page, ready?.pages.length || 1), to = now + by
    const shown = el?.querySelectorAll<HTMLElement>('.hwp-page')[now - 1]
    if (!el || !shown || to < 1 || to > (ready?.pages.length || 1)) return false
    if (upright ? shown.offsetHeight > el.clientHeight : canScroll(el, by, false)) return false
    goTo(to)
    return true
  })

  return <>
    {slot && ready && createPortal(<>
      <PageControl page={Math.min(page, ready.pages.length)} count={ready.pages.length} onGo={goTo}/>
      <ZoomControl zoom={zoom} onOut={() => setZoom(z => [...ZOOM_LEVELS].reverse().find(v => v < z - 0.001) || z)}
        onIn={() => setZoom(z => ZOOM_LEVELS.find(v => v > z + 0.001) || z)} onReset={() => setZoom(1)} resetTitle="폭에 맞추기"/>
      <IconTool icon="refresh" label="다시 불러오기" onClick={onReload}/>
    </>, slot)}
    {!doc ? <div className="viewer-empty">한글 문서를 그리는 중…</div>
      : 'error' in doc ? <div className="viewer-empty file-note">
        <p>{doc.error}</p>
        {other && <button className="btn" onClick={other}>LibreOffice로 열어 보기</button>}
      </div>
      : <div ref={scroller} tabIndex={-1} className="hwp-pages" onScroll={onScroll}>
        {width > 0 && doc.pages.map((p, i) => <HwpPage key={`${doc.prefix}${i}`} hwp={doc.hwp} index={i} prefix={`${doc.prefix}p${i}-`} w={p.w * scale} h={p.h * scale} root={scroller} queue={queue}/>)}
      </div>}
  </>
}

type DrawQueue = {add: (page: HTMLElement, step: () => void) => void; drop: (page: HTMLElement) => void; stop: () => void}

/** Pages come near the view faster than they can be drawn: rhwp lays a page out in
 *  10–250 ms and sanitizing its SVG (200–800 KB) takes as long again. Drawn as each
 *  came near, a scroll that brought several near held the page, scrolling included,
 *  for most of a second. Here each step is a task of its own, the page nearest the
 *  middle of the view first, so scrolling and input go between them. */
export function drawQueue(root: React.RefObject<HTMLDivElement | null>): DrawQueue {
  const steps = new Map<HTMLElement, () => void>()
  let timer = 0
  const next = () => {
    timer = 0
    const view = root.current?.getBoundingClientRect()
    if (!view || !steps.size) return
    const mid = view.top + view.height / 2
    let page: HTMLElement | null = null, best = Infinity
    for (const el of steps.keys()) {
      const r = el.getBoundingClientRect(), distance = Math.abs(r.top + r.height / 2 - mid)
      if (distance < best) { best = distance; page = el }
    }
    const step = steps.get(page!)!
    steps.delete(page!)
    step()   // it may add the page's next step
    if (steps.size && !timer) timer = window.setTimeout(next)
  }
  return {
    add: (page, step) => { steps.set(page, step); if (!timer) timer = window.setTimeout(next) },
    drop: page => { steps.delete(page) },
    stop: () => { window.clearTimeout(timer); timer = 0; steps.clear() },
  }
}

function HwpPage({hwp, index, prefix, w, h, root, queue}: {hwp: Doc; index: number; prefix: string; w: number; h: number; root: React.RefObject<HTMLDivElement | null>; queue: DrawQueue}) {
  const el = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const page = el.current
    if (!page || near) return
    const watch = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) setNear(true) }, {root: root.current, rootMargin: `${AHEAD} 0px`})
    watch.observe(page)
    return () => watch.disconnect()
  }, [near])
  useEffect(() => {
    const page = el.current
    if (!near || !page) return
    const failed = () => { page.textContent = `${index + 1}쪽을 그리지 못했습니다.` }
    queue.add(page, () => {
      let svg: string
      try { svg = hwp.renderPageSvg(index) } catch { failed(); return }
      queue.add(page, () => { try { page.replaceChildren(pageNode(svg, prefix)) } catch { failed() } })
    })
    return () => queue.drop(page)
  }, [near, hwp, index])
  return <div ref={el} className="hwp-page" style={{width: w, height: h}} aria-label={`${index + 1}쪽`}/>
}
