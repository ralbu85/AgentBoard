import { useState, useEffect, useRef, useCallback, memo, type ReactNode } from 'react'
import { PdfViewer } from '../PdfViewer'
import { IconTool, ZoomControl } from './ToolbarControls'
import { renderMarkdown } from '../../markdown'
import { sanitize } from '../../sanitize'

// Lazy highlight.js
let _hljs: any = null
let _hljsLoading: Promise<void> | null = null

const LANG_MAP: Record<string, string> = {
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', jsx: 'javascript',
  json: 'json', sh: 'bash', bash: 'bash', zsh: 'bash',
  css: 'css', html: 'xml', xml: 'xml', svg: 'xml',
  sql: 'sql', yaml: 'yaml', yml: 'yaml',
  go: 'go', rs: 'rust', java: 'java',
  c: 'cpp', cpp: 'cpp', h: 'cpp', hpp: 'cpp',
  tex: 'latex', sty: 'latex', cls: 'latex', bib: 'latex',
  latex: 'latex', r: 'r',
}

export async function getHljs() {
  if (_hljs) return _hljs
  if (!_hljsLoading) {
    _hljsLoading = (async () => {
      const [{ default: hljs }, ...langs] = await Promise.all([
        import('highlight.js/lib/core'),
        import('highlight.js/lib/languages/python'),
        import('highlight.js/lib/languages/javascript'),
        import('highlight.js/lib/languages/typescript'),
        import('highlight.js/lib/languages/json'),
        import('highlight.js/lib/languages/bash'),
        import('highlight.js/lib/languages/css'),
        import('highlight.js/lib/languages/xml'),
        import('highlight.js/lib/languages/sql'),
        import('highlight.js/lib/languages/yaml'),
        import('highlight.js/lib/languages/go'),
        import('highlight.js/lib/languages/rust'),
        import('highlight.js/lib/languages/java'),
        import('highlight.js/lib/languages/cpp'),
        import('highlight.js/lib/languages/latex'),
        import('highlight.js/lib/languages/r'),
        import('highlight.js/lib/languages/diff'),
      ])
      const names = ['python','javascript','typescript','json','bash','css','xml','sql','yaml','go','rust','java','cpp','latex','r','diff']
      langs.forEach((m, i) => hljs.registerLanguage(names[i], m.default))
      _hljs = hljs
    })()
  }
  await _hljsLoading
  return _hljs!
}

async function getMarkdownRenderer() {
  return renderMarkdown
}

function splitHighlightedLines(html: string): string[] {
  const rawLines = html.split('\n')
  const result: string[] = []
  const openTags: string[] = []
  for (const raw of rawLines) {
    let line = openTags.join('') + raw
    const opens = raw.match(/<span[^>]*>/g) || []
    const closes = raw.match(/<\/span>/g) || []
    for (const tag of opens) openTags.push(tag)
    for (let i = 0; i < closes.length; i++) openTags.pop()
    line += '</span>'.repeat(openTags.length)
    result.push(line)
  }
  return result
}

export interface Memo {
  startLine: number
  startCol?: number
  endLine: number
  endCol?: number
  text: string
  selectedText?: string
}

export interface SelectionInfo {
  startLine: number
  startCol: number
  endLine: number
  endCol: number
  text: string
  x: number
  y: number
}

interface Props {
  content: string
  type: 'code' | 'markdown' | 'latex' | 'pdf' | 'image'
  lang: string
  memos?: Memo[]
  noLineNumbers?: boolean
  onContextMenu?: (info: SelectionInfo) => void
  mark?: ReactNode   // what the file is, first in a picture's toolbar
}

export const FileContent = memo(function FileContent({ content, type, lang, memos, noLineNumbers, onContextMenu: onCtxMenu, mark }: Props) {
  const [highlighted, setHighlighted] = useState('')
  const [highlightedLines, setHighlightedLines] = useState<string[]>([])
  const [mdHtml, setMdHtml] = useState('')
  const codeRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (type === 'code') {
      const escaped = content.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
      setHighlighted(escaped)
      setHighlightedLines(escaped.split('\n'))
      const mappedLang = LANG_MAP[lang] || lang
      getHljs().then(hljs => {
        try {
          let html: string
          if (mappedLang && hljs.getLanguage(mappedLang)) {
            html = hljs.highlight(content, { language: mappedLang }).value
          } else {
            html = hljs.highlightAuto(content).value
          }
          html = sanitize(html)
          setHighlighted(html)
          setHighlightedLines(splitHighlightedLines(html))
        } catch {}
      })
    } else if (type === 'markdown') {
      setMdHtml(content.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br/>'))
      getMarkdownRenderer().then(render => { setMdHtml(render(content)) })
    }
  }, [content, lang, type])

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    if (!onCtxMenu) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !sel.toString().trim()) return
    e.preventDefault() // suppress browser context menu

    const selectedText = sel.toString()
    const range = sel.getRangeAt(0)
    const pre = codeRef.current
    if (!pre) return
    const rows = pre.querySelectorAll('tr')

    const findPos = (node: Node, offset: number) => {
      let el: HTMLElement | null = node instanceof HTMLElement ? node : node.parentElement
      while (el && el.tagName !== 'TR') el = el.parentElement
      const line = el ? Array.from(rows).indexOf(el as HTMLTableRowElement) + 1 : 0
      const td = el?.querySelector('.fv-line-content')
      if (!td) return { line, col: offset + 1 }
      const r = document.createRange()
      r.setStart(td, 0)
      r.setEnd(node, offset)
      const col = r.toString().length + 1
      return { line, col }
    }

    const start = findPos(range.startContainer, range.startOffset)
    const end = findPos(range.endContainer, range.endOffset)
    if (!start.line || !end.line) return

    onCtxMenu({ startLine: start.line, startCol: start.col, endLine: end.line, endCol: end.col, text: selectedText, x: e.clientX, y: e.clientY })
  }, [onCtxMenu])

  if (type === 'pdf') return <PdfViewer url={content} />
  if (type === 'image') return <ImageView src={content} mark={mark} />
  if (type === 'markdown') return <div className="fv-markdown" dangerouslySetInnerHTML={{ __html: mdHtml }} />

  // Simple mode (overlay behind textarea): no line numbers, no table
  if (noLineNumbers) {
    return (
      <pre className="fv-code hljs" ref={codeRef}>
        <code dangerouslySetInnerHTML={{ __html: highlighted }} />
      </pre>
    )
  }

  // Full mode with line numbers + memo indicators
  const memoByLine = new Map<number, string>()
  if (memos) {
    for (const m of memos) {
      for (let i = m.startLine; i <= m.endLine; i++) {
        const existing = memoByLine.get(i)
        memoByLine.set(i, existing ? existing + '\n' + m.text : m.text)
      }
    }
  }

  return (
    <pre className="fv-code fv-code-lines" ref={codeRef} onContextMenu={handleContextMenu}>
      <table className="fv-line-table">
        <tbody>
          {highlightedLines.map((lineHtml, i) => {
            const num = i + 1
            const lineMemo = memoByLine.get(num)
            return (
              <tr key={num} className={lineMemo ? 'ln-memo' : undefined}>
                <td className="fv-gutter">{lineMemo && <span className="gutter-dot" />}{num}</td>
                <td className="fv-line-content" data-memo={lineMemo || undefined}>
                  <code dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </pre>
  )
})

// Zoomable / pannable image viewer, with the same toolbar as every other file.
// At 100% the picture fits the pane. The wheel (and a trackpad's pinch) zooms
// about the pointer; a mouse, a pen or a finger drags it; two fingers pinch.
interface ImageSpot { zoom: number; x: number; y: number }
const clampImageZoom = (z: number) => Math.min(8, Math.max(0.1, z))
// Zoom to `zoom` keeping the point `p` (from the picture's resting centre) where it is.
const zoomAbout = (view: ImageSpot, zoom: number, p: { x: number; y: number }): ImageSpot => {
  const k = zoom / view.zoom
  return { zoom, x: p.x - k * (p.x - view.x), y: p.y - k * (p.y - view.y) }
}
function ImageView({ src, mark }: { src: string; mark?: ReactNode }) {
  const [view, setView] = useState<ImageSpot>({ zoom: 1, x: 0, y: 0 })
  const viewRef = useRef(view); viewRef.current = view
  const [bust, setBust] = useState(0)
  const [failed, setFailed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  // The picture's resting centre on screen: where it is drawn, less the pan.
  const centre = () => {
    const r = img.current?.getBoundingClientRect(), v = viewRef.current
    return r ? { x: r.left + r.width / 2 - v.x, y: r.top + r.height / 2 - v.y } : { x: 0, y: 0 }
  }
  useEffect(() => {
    const node = area.current
    if (!node) return
    // Not passive: a Ctrl+wheel (a pinch) would zoom the whole app.
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY
      const v = viewRef.current, c = centre()
      setView(zoomAbout(v, clampImageZoom(v.zoom * Math.exp(-Math.max(-50, Math.min(50, dy)) / 200)), { x: e.clientX - c.x, y: e.clientY - c.y }))
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [])
  // Pointers down now, and the gesture's start: re-taken whenever one comes or goes.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const start = useRef<{ view: ImageSpot; points: { x: number; y: number }[]; centre: { x: number; y: number } } | null>(null)
  const begin = () => { start.current = { view: viewRef.current, points: [...pointers.current.values()], centre: centre() } }
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    begin(); setDragging(true)
  }
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.has(e.pointerId) || !start.current) return
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const { view: from, points, centre: c } = start.current, now = [...pointers.current.values()]
    if (points.length === 1) { setView({ ...from, x: from.x + now[0].x - points[0].x, y: from.y + now[0].y - points[0].y }); return }
    const mid = (p: { x: number; y: number }[]) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 })
    const dist = (p: { x: number; y: number }[]) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1
    const m0 = mid(points), m1 = mid(now)
    const pinched = zoomAbout(from, clampImageZoom(from.zoom * dist(now) / dist(points)), { x: m0.x - c.x, y: m0.y - c.y })
    setView({ ...pinched, x: pinched.x + m1.x - m0.x, y: pinched.y + m1.y - m0.y })
  }
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(e.pointerId)) return
    if (pointers.current.size) begin(); else { start.current = null; setDragging(false) }
  }
  const reset = () => setView({ zoom: 1, x: 0, y: 0 })
  // Re-fetch the image (agent may have regenerated it) without touching zoom/pan.
  const refresh = () => setBust((b) => b + 1)
  const imgSrc = bust > 0 ? src + (src.includes('?') ? '&' : '?') + '_r=' + bust : src
  useEffect(() => setFailed(false), [imgSrc])
  return (
    <div className="fv-image-view">
      <div className="doc-toolbar">
        {mark}
        <ZoomControl zoom={view.zoom} onOut={() => setView((v) => zoomAbout(v, clampImageZoom(v.zoom * 0.8), { x: 0, y: 0 }))}
          onIn={() => setView((v) => zoomAbout(v, clampImageZoom(v.zoom * 1.25), { x: 0, y: 0 }))}
          onReset={reset} resetTitle="창에 맞추기, 가운데로" />
        <IconTool icon="refresh" label="다시 불러오기" onClick={refresh} />
      </div>
      <div ref={area} className={`fv-image${dragging ? ' dragging' : ''}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        onDoubleClick={reset}>
        {failed ? <p className="fv-image-error">그림을 읽지 못했습니다. 지워졌거나 브라우저가 열 수 없는 형식일 수 있습니다.</p>
          : <img ref={img} src={imgSrc} alt="" draggable={false} onError={() => setFailed(true)}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }} />}
      </div>
    </div>
  )
}
