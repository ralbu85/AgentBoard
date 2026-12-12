import DOMPurify, {type Config} from 'dompurify'
import {useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {renderMarkdown} from '../../markdown'

// One output of a code cell, as Jupyter stores it (nbformat 4).
export interface NbOutput {
  output_type: string
  name?: string                              // stream: stdout | stderr
  text?: string | string[]                   // stream
  data?: Record<string, unknown>             // execute_result / display_data
  metadata?: Record<string, any>
  execution_count?: number | null
  ename?: string; evalue?: string; traceback?: string[]  // error
}

export const joinSrc = (s: unknown): string => Array.isArray(s) ? s.join('') : typeof s === 'string' ? s : ''

/** What a terminal leaves of stream text, as JupyterLab shows it (the server's
 *  `fold_stream`): a backspace removes the character before it, a carriage
 *  return writes the rest of its line over the line's start. Files written
 *  elsewhere still carry every redraw of a progress bar. */
export function foldStream(text: string): string {
  if (!text.includes('\r') && !text.includes('\b')) return text
  return text.replace(/\r+\n/g, '\n').split('\n').map(line => {
    let shown = ''
    for (let segment of line.split('\r')) {
      if (segment.includes('\b')) {
        const kept: string[] = []
        for (const char of segment) { if (char !== '\b') kept.push(char); else kept.pop() }
        segment = kept.join('')
      }
      shown = segment + shown.slice(segment.length)
    }
    return shown
  }).join('\n')
}

// Every escape sequence: CSI (colours, erase, cursor moves), OSC (links, titles), charset picks.
const ESCAPE = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-2A-Z]|\x1b[=>78]/g

export interface AnsiRun { text: string; cls: string }
/** Text without its escape sequences, in runs of one colour (SGR foreground and
 *  bold; the 16 colours map to the app's tokens in index.css, `.nb-ansi-*`). */
export function ansiRuns(text: string): AnsiRun[] {
  if (!text.includes('\x1b')) return [{text, cls: ''}]
  const runs: AnsiRun[] = []
  let fg = -1, bold = false, last = 0
  const push = (part: string) => {
    if (!part) return
    const cls = [fg >= 0 ? `nb-ansi-${fg}` : '', bold ? 'nb-ansi-bold' : ''].filter(Boolean).join(' ')
    const prev = runs[runs.length - 1]
    if (prev && prev.cls === cls) prev.text += part
    else runs.push({text: part, cls})
  }
  for (const match of text.matchAll(ESCAPE)) {
    push(text.slice(last, match.index))
    last = match.index! + match[0].length
    if (match[2] !== 'm') continue
    const codes = match[1] === '' ? [0] : match[1].split(/[;:]/).map(Number)
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]
      if (code === 0) { fg = -1; bold = false }
      else if (code === 1) bold = true
      else if (code === 22) bold = false
      else if (code === 39) fg = -1
      else if (code >= 30 && code <= 37) fg = code - 30
      else if (code >= 90 && code <= 97) fg = code - 90
      else if (code === 38 || code === 48 || code === 58) {
        const mode = codes[i + 1]
        if (code === 38) fg = mode === 5 && codes[i + 2] < 16 ? codes[i + 2] % 8 : -1
        i += mode === 5 ? 2 : mode === 2 ? 4 : 0
      }
    }
  }
  push(text.slice(last))
  return runs
}

export const MAX_LINES = 5000
const MAX_CHARS = 400_000
/** The last MAX_LINES lines (and at most MAX_CHARS characters) of a long text,
 *  with how many lines were left out; null when it is short enough. */
export function lastLines(text: string): {text: string; hidden: number} | null {
  let from = text.length - (text.endsWith('\n') ? 1 : 0), lines = 0
  while (lines < MAX_LINES) {
    const at = from > 0 ? text.lastIndexOf('\n', from - 1) : -1
    if (at < 0) break
    from = at; lines++
  }
  let start = lines < MAX_LINES ? 0 : from + 1
  if (text.length - start > MAX_CHARS) start = text.length - MAX_CHARS
  if (start <= 0) return null
  let hidden = 0
  for (let at = text.indexOf('\n'); at >= 0 && at < start; at = text.indexOf('\n', at + 1)) hidden++
  return {text: text.slice(start), hidden}
}

/** Stream, plain and error text: folded, coloured, long ones cut to their end. */
function TextOutput({text, className}: {text: string; className: string}) {
  const [full, setFull] = useState(false)
  const folded = useMemo(() => foldStream(text), [text])
  const cut = useMemo(() => full ? null : lastLines(folded), [folded, full])
  const runs = useMemo(() => ansiRuns(cut ? cut.text : folded), [cut, folded])
  const coloured = runs.some(run => run.cls)
  return <>
    {cut && <div className="nb-output-note">{cut.hidden ? `앞의 ${cut.hidden.toLocaleString()}줄은 생략했습니다.` : '앞부분은 생략했습니다.'}<button type="button" className="nb-output-more" onClick={() => setFull(true)}>전체 보기</button></div>}
    <pre className={`${className} nb-output-scroll${coloured ? ' nb-ansi' : ''}`}>
      {runs.length === 1 && !runs[0].cls ? runs[0].text : runs.map((run, i) => <span key={i} className={run.cls || undefined}>{run.text}</span>)}
    </pre>
  </>
}

// An output's HTML is sanitized (no scripts, no handlers, no external sheets)
// and set into its own shadow root, so its <style> (pandas Styler, a page's
// CSS) styles only itself, never the app around it.
const HTML_PURIFY: Config = {ADD_ATTR: ['target'], FORBID_TAGS: ['link', 'meta', 'base'], FORCE_BODY: true}
const HTML_STYLE = `:host{display:block}
table{border-collapse:collapse;margin:6px 0}
th,td{border:1px solid var(--border);padding:3px 10px;text-align:right}
th{background:var(--bg-tertiary);font-weight:600}
img,svg{max-width:100%;height:auto}
a{color:var(--accent-text)}`
const MEDIA = 'img,svg,table,canvas,video,audio,math,progress,input'
function shows(fragment: DocumentFragment) {
  if (fragment.querySelector(MEDIA)) return true
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.localName !== 'style' && node.textContent?.trim()) return true
  }
  return false
}

function HtmlOutput({html, fallback}: {html: string; fallback: () => ReactNode}) {
  const host = useRef<HTMLDivElement>(null)
  const fragment = useMemo(() => {
    const clean = DOMPurify.sanitize(html, {...HTML_PURIFY, RETURN_DOM_FRAGMENT: true}) as unknown as DocumentFragment
    // A chart drawn by its script (Plotly, Bokeh) is an empty box once the script is gone.
    return shows(clean) ? clean : null
  }, [html])
  useLayoutEffect(() => {
    const el = host.current
    if (!el || !fragment) return
    const root = el.shadowRoot || el.attachShadow({mode: 'open'})
    const style = document.createElement('style')
    style.textContent = HTML_STYLE
    root.replaceChildren(style, fragment.cloneNode(true))
  }, [fragment])
  return fragment ? <div ref={host} className="nb-html"/> : <>{fallback()}</>
}

const WIDGET = 'application/vnd.jupyter.widget-view+json'
// Rendered markdown keeps its HTML; a <style> in it would reach the whole app.
const withoutSheets = (html: string) => html.replace(/<style\b[\s\S]*?<\/style>|<link\b[^>]*>/gi, '')

export function Output({out}: {out: NbOutput}) {
  if (out.output_type === 'stream') {
    return <TextOutput text={joinSrc(out.text)} className={`nb-stream ${out.name === 'stderr' ? 'nb-stderr' : ''}`}/>
  }
  if (out.output_type === 'error') {
    const tb = (out.traceback || []).map(joinSrc).join('\n')
    return <TextOutput text={tb || `${out.ename ?? 'Error'}: ${out.evalue ?? ''}`} className="nb-error"/>
  }
  return <RichOutput data={out.data || {}} metadata={out.metadata}/>
}

// execute_result / display_data: the richest kind that can be shown safely.
function RichOutput({data, metadata, skipHtml = false}: {data: Record<string, unknown>; metadata?: Record<string, any>; skipHtml?: boolean}) {
  for (const mime of ['image/png', 'image/jpeg', 'image/gif']) {
    if (data[mime]) {
      const size = metadata?.[mime]   // retina figures name their size
      return <img className="nb-img" src={`data:${mime};base64,${joinSrc(data[mime]).replace(/\n/g, '')}`} width={size?.width} alt=""/>
    }
  }
  if (data['image/svg+xml']) {
    // via <img> data-URI, never inline — an <img>-loaded SVG can't run scripts
    return <img className="nb-img nb-img-svg" src={`data:image/svg+xml;utf8,${encodeURIComponent(joinSrc(data['image/svg+xml']))}`} alt=""/>
  }
  if (data['text/html'] && !skipHtml) {
    return <HtmlOutput html={joinSrc(data['text/html'])} fallback={() => <RichOutput data={data} metadata={metadata} skipHtml/>}/>
  }
  for (const mime of ['text/markdown', 'text/latex']) {
    if (data[mime]) {
      return <div className="nb-main md-rendered" dangerouslySetInnerHTML={{__html: withoutSheets(renderMarkdown(joinSrc(data[mime])))}}/>
    }
  }
  if (data['application/json'] !== undefined) {
    const v = data['application/json']
    return <TextOutput text={typeof v === 'string' ? v : JSON.stringify(v, null, 2)} className="nb-stream"/>
  }
  const widget = data[WIDGET] !== undefined
  const plain = data['text/plain'] ? <TextOutput text={joinSrc(data['text/plain'])} className="nb-stream"/> : null
  if (widget) return <>{plain}<div className="nb-output-note">대화형 위젯(ipywidgets)은 여기서 동작하지 않습니다.{plain ? ' 위는 그 텍스트 표현입니다.' : ''}</div></>
  if (plain) return plain
  const kinds = Object.keys(data).filter(mime => data[mime] !== undefined && data[mime] !== '')
  if (!kinds.length) return null
  return <div className="nb-output-note">여기서 표시할 수 없는 출력입니다 ({kinds.join(', ')}).</div>
}
