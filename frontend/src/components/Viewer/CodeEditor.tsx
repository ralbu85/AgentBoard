import { useEffect, useRef, type CSSProperties } from 'react'
import { EditorView, keymap, lineNumbers, highlightActiveLine, Decoration, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { EditorState, type Extension, StateField, StateEffect, Compartment, Prec } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab, insertNewline } from '@codemirror/commands'
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import {bracketMatching, indentOnInput, foldGutter, HighlightStyle, syntaxHighlighting} from '@codemirror/language'
import {tags} from '@lezer/highlight'
import { oneDark, oneDarkTheme } from '@codemirror/theme-one-dark'
import type { Memo, SelectionInfo } from './FileContent'

import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { cpp } from '@codemirror/lang-cpp'
import { java } from '@codemirror/lang-java'
import { rust } from '@codemirror/lang-rust'
import { sql } from '@codemirror/lang-sql'
import { yaml } from '@codemirror/lang-yaml'
import { markdown } from '@codemirror/lang-markdown'
import { go } from '@codemirror/lang-go'
import { latex } from 'codemirror-lang-latex'

function getLangExt(lang: string): Extension {
  switch (lang) {
    case 'python': case 'py': return python()
    case 'javascript': case 'js': case 'mjs': case 'cjs': case 'jsx': return javascript({ jsx: true })
    case 'typescript': case 'ts': return javascript({ typescript: true })
    case 'tsx': return javascript({ jsx: true, typescript: true })
    case 'json': return json()
    case 'html': case 'xml': case 'svg': return html()
    case 'css': return css()
    case 'cpp': case 'c': case 'h': case 'hpp': return cpp()
    case 'java': return java()
    case 'rust': case 'rs': return rust()
    case 'sql': return sql()
    case 'yaml': case 'yml': return yaml()
    case 'markdown': case 'md': case 'mdx': return markdown()
    case 'go': return go()
    case 'latex': case 'tex': case 'sty': case 'cls': case 'bib': return latex()
    case 'r': case 'rmd': return markdown()
    default: return []
  }
}

// Restrained notebook palette: identifiers and numbers stay neutral;
// only keywords, strings and comments receive subtle color distinctions.
const notebookHighlight = HighlightStyle.define([
  {tag: [tags.name, tags.number, tags.bool, tags.null, tags.operator, tags.punctuation], color: '#c9cdd2'},
  {tag: tags.keyword, color: '#a6bcd4'},
  {tag: [tags.string, tags.regexp], color: '#afc0ab'},
  {tag: tags.comment, color: '#939ba5'},
  {tag: [tags.heading, tags.link], color: '#a6bcd4'},
  {tag: tags.invalid, textDecoration: 'underline wavy #bd9292'},
])
const notebookTheme = EditorView.theme({
  '&': {color: '#c9cdd2', backgroundColor: 'var(--bg-primary)'},
  '.cm-gutters': {color: '#939ba5', backgroundColor: 'var(--bg-primary)', border: 'none'},
  '.cm-activeLine, .cm-activeLineGutter': {backgroundColor: 'rgba(180,190,200,.035)'},
})

// A LaTeX document's source is mostly prose. Its text gets the page's text
// colour and markup steps back: commands muted, braces dim, math one soft colour.
const proseHighlight = HighlightStyle.define([
  {tag: [tags.content, tags.number], color: 'var(--text-primary)'},
  {tag: tags.heading, color: 'var(--text-primary)', fontWeight: '650'},
  {tag: [tags.keyword, tags.definitionKeyword, tags.labelName, tags.strong, tags.emphasis, tags.monospace], color: '#9fb0c8'},
  {tag: tags.className, color: '#a6bcd4'},
  {tag: [tags.bracket, tags.operator, tags.punctuation], color: '#7d8390'},
  {tag: [tags.processingInstruction, tags.variableName], color: '#d2c18f'},
  {tag: [tags.string, tags.meta], color: '#afc0ab'},
  {tag: tags.comment, color: 'var(--text-muted)'},
  {tag: tags.invalid, textDecoration: 'underline wavy #bd9292'},
])
const proseTheme = EditorView.theme({
  '&': {color: 'var(--text-primary)', backgroundColor: 'var(--bg-primary)'},
  '.cm-gutters': {color: 'var(--text-muted)', backgroundColor: 'var(--bg-primary)', border: 'none'},
  '.cm-activeLine, .cm-activeLineGutter': {backgroundColor: 'rgba(180,190,200,.035)'},
})
// A sectioning command's line reads as a heading.
const SECTION = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph)\*?\s*[[{]/
const sectionLine: Record<string, Decoration> = {
  part: Decoration.line({class: 'cm-tex-h1'}), chapter: Decoration.line({class: 'cm-tex-h1'}), section: Decoration.line({class: 'cm-tex-h1'}),
  subsection: Decoration.line({class: 'cm-tex-h2'}),
  subsubsection: Decoration.line({class: 'cm-tex-h3'}), paragraph: Decoration.line({class: 'cm-tex-h3'}),
}
function sectionLines(view: EditorView) {
  const lines = []
  for (const {from, to} of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos)
      const level = SECTION.exec(line.text)?.[1]
      if (level) lines.push(sectionLine[level].range(line.from))
      pos = line.to + 1
    }
  }
  return Decoration.set(lines)
}
const texHeadings = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = sectionLines(view) }
  update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged) this.decorations = sectionLines(update.view) }
}, {decorations: plugin => plugin.decorations})

// The line linked to a spot of the PDF beside it, marked until the next link.
const linkedLine = Decoration.line({ class: 'cm-linked-line' })
const setLinked = StateEffect.define<number | null>()
const linkedField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setLinked)) {
      return e.value && e.value <= tr.state.doc.lines ? Decoration.set([linkedLine.range(tr.state.doc.line(e.value).from)]) : Decoration.none
    }
    return deco.map(tr.changes)
  },
  provide: f => EditorView.decorations.from(f),
})

// Memo line highlight decoration
const memoLineDeco = Decoration.line({ class: 'cm-memo-line' })
const setMemosEffect = StateEffect.define<{ startLine: number; endLine: number }[]>()

const memoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const e of tr.effects) {
      if (e.is(setMemosEffect)) {
        const builder: any[] = []
        for (const m of e.value) {
          for (let l = m.startLine; l <= m.endLine; l++) {
            if (l <= tr.state.doc.lines) {
              builder.push(memoLineDeco.range(tr.state.doc.line(l).from))
            }
          }
        }
        return Decoration.set(builder.sort((a: any, b: any) => a.from - b.from))
      }
    }
    return decos.map(tr.changes)
  },
  provide: f => EditorView.decorations.from(f),
})

interface Props {
  content: string
  lang: string
  memos?: Memo[]
  onChange: (value: string) => void
  viewState?: { editorScroll?: number; cursor?: number }
  reveal?: { from: number; to: number; seq: number; top?: boolean }   // select this range and scroll it into view (a new seq each time), centred or at the top
  onViewChange?: (view: {editorScroll: number; cursor: number}) => void
  onSave: () => void
  onContextMenu?: (info: SelectionInfo) => void
  readOnly?: boolean
  onRun?: () => void
  compact?: boolean
  prose?: boolean   // a document's source (LaTeX): the reading face and size, in a column
  font?: string     // the prose's font-family
  onTop?: (line: number) => void   // the line (from 1) at the top of the view, as it scrolls
  onCaretClick?: (line: number) => void   // a click (not a drag) put the caret on this line
  linked?: { line: number; seq: number }   // the line linked to the PDF beside it: marked until the next one
  ariaLabel?: string
}

export function CodeEditor({ content, lang, memos, onChange, onSave, onContextMenu, viewState, onViewChange, readOnly=false, onRun, compact=false, prose=false, font, onTop, onCaretClick, linked, ariaLabel, reveal }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const readonlyComp=useRef(new Compartment())
  const cbRef = useRef({ onChange, onSave, onContextMenu, onViewChange, onRun, onTop, onCaretClick })
  cbRef.current = { onChange, onSave, onContextMenu, onViewChange, onRun, onTop, onCaretClick }

  // Recreate editor when lang changes (tab switch)
  useEffect(() => {
    if (!containerRef.current) return

    // Font size: Ctrl+= / Ctrl+- / Ctrl+0, persisted. Reconfigured via compartment.
    // Prose starts at the reading size (--fs-content) and keeps its own.
    const fontComp = new Compartment()
    const fontKey = prose ? 'agentboard.cmFont.prose' : 'agentboard.cmFont', baseFs = prose ? 15 : 13
    const readFs = () => { const n = parseInt(localStorage.getItem(fontKey) || String(baseFs), 10); return isNaN(n) ? baseFs : Math.min(24, Math.max(9, n)) }
    const fontTheme = (fs: number) => EditorView.theme({ '&': { fontSize: `${fs}px` } })
    const setFs = (n: number) => {
      const fs = Math.min(24, Math.max(9, n))
      localStorage.setItem(fontKey, String(fs))
      viewRef.current?.dispatch({ effects: fontComp.reconfigure(fontTheme(fs)) })
    }

    const extensions: Extension[] = [
      lineNumbers(),
      bracketMatching(), ...(compact ? [] : [indentOnInput()]), foldGutter(),
      ...(compact ? [Prec.highest(keymap.of([{key:'Enter',run:view=>{if(!view.state.readOnly)insertNewline(view);return true}}]))] : []),
      readonlyComp.current.of(EditorState.readOnly.of(readOnly)),
      EditorView.contentAttributes.of({'aria-label':ariaLabel||'코드 편집기'}),
      highlightActiveLine(),
      history(),
      search({ top: true }),
      highlightSelectionMatches(),
      fontComp.of(fontTheme(readFs())),
      keymap.of([
        {key: 'Shift-Enter',run:()=>{if(!cbRef.current.onRun)return false;if(!viewRef.current?.state.readOnly)cbRef.current.onRun();return true}},
        {key: 'Ctrl-Enter',run:()=>{if(!cbRef.current.onRun)return false;if(!viewRef.current?.state.readOnly)cbRef.current.onRun();return true}},
        indentWithTab,
        ...searchKeymap,   // Ctrl+F find, Ctrl+H replace, F3 next
        ...defaultKeymap,
        ...historyKeymap,
        { key: 'Mod-s', run: () => { cbRef.current.onSave(); return true } },
        { key: 'Mod-=', run: () => { setFs(readFs() + 1); return true } },
        { key: 'Mod-Shift-=', run: () => { setFs(readFs() + 1); return true } },
        { key: 'Mod--', run: () => { setFs(readFs() - 1); return true } },
        { key: 'Mod-0', run: () => { setFs(baseFs); return true } },
      ]),
      EditorView.domEventHandlers({mouseup: (e, view) => {
        // The selection is final once the button is up.
        if (e.button === 0 && cbRef.current.onCaretClick) window.setTimeout(() => {
          const sel = view.state.selection.main
          if (sel.empty) cbRef.current.onCaretClick?.(view.state.doc.lineAt(sel.head).number)
        })
        return false
      }}),
      EditorView.updateListener.of(update => {
        if (update.docChanged) cbRef.current.onChange(update.state.doc.toString())
        if (update.selectionSet) cbRef.current.onViewChange?.({editorScroll: update.view.scrollDOM.scrollTop, cursor: update.state.selection.main.head})
      }),
      ...(compact ? [oneDarkTheme, notebookTheme, syntaxHighlighting(notebookHighlight)]
        : prose ? [oneDarkTheme, proseTheme, syntaxHighlighting(proseHighlight), texHeadings] : [oneDark]),
      // A notebook cell scrolls with the page: keep the caret out from under the sticky notebook toolbar.
      ...(compact ? [EditorView.scrollMargins.of(view => {
        const head = view.dom.closest('.nb-interactive')?.querySelector('.nb-head')?.getBoundingClientRect()
        return head && head.bottom > view.scrollDOM.getBoundingClientRect().top ? {top: head.height} : null
      })] : []),
      ...(compact && lang !== 'markdown' ? [] : [EditorView.lineWrapping]),
      getLangExt(lang),
      memoField,
      linkedField,
    ]

    const view = new EditorView({
      state: EditorState.create({ doc: content, extensions, selection: {anchor: Math.min(content.length, viewState?.cursor || 0)} }),
      parent: containerRef.current,
    })
    viewRef.current = view
    let topFrame = 0
    const top = () => {
      topFrame = 0
      const block = view.lineBlockAtHeight(view.scrollDOM.getBoundingClientRect().top - view.documentTop + 10)
      cbRef.current.onTop?.(view.state.doc.lineAt(block.from).number)
    }
    const scroll = () => {
      cbRef.current.onViewChange?.({editorScroll: view.scrollDOM.scrollTop, cursor: view.state.selection.main.head})
      if (cbRef.current.onTop && !topFrame) topFrame = requestAnimationFrame(top)
    }
    const frame = requestAnimationFrame(() => { view.scrollDOM.scrollTop = viewState?.editorScroll || 0; top() })
    view.scrollDOM.addEventListener('scroll', scroll)

    const handleCtx = (e: MouseEvent) => {
      const sel = view.state.selection.main
      if (sel.from === sel.to || !cbRef.current.onContextMenu) return
      e.preventDefault()
      const from = view.state.doc.lineAt(sel.from)
      const to = view.state.doc.lineAt(sel.to)
      cbRef.current.onContextMenu({
        startLine: from.number, startCol: sel.from - from.from + 1,
        endLine: to.number, endCol: sel.to - to.from + 1,
        text: view.state.sliceDoc(sel.from, sel.to),
        x: e.clientX, y: e.clientY,
      })
    }
    view.dom.addEventListener('contextmenu', handleCtx)
    // Prose sits in a column: a click beside it puts the caret on that line,
    // as a click past a line's end does (CodeMirror listens on the column only).
    const besideColumn = (e: MouseEvent) => {
      if (e.button !== 0 || e.target !== view.scrollDOM) return
      const column = view.contentDOM.getBoundingClientRect()
      const pos = e.clientX >= column.right ? view.posAtCoords({x: column.right - 1, y: e.clientY}) : null
      if (pos == null) return
      e.preventDefault(); view.focus(); view.dispatch({selection: {anchor: pos}})
      cbRef.current.onCaretClick?.(view.state.doc.lineAt(pos).number)
    }
    if (prose) view.scrollDOM.addEventListener('mousedown', besideColumn)

    return () => {
      cancelAnimationFrame(frame); cancelAnimationFrame(topFrame)
      view.scrollDOM.removeEventListener('scroll', scroll)
      view.scrollDOM.removeEventListener('mousedown', besideColumn)
      view.dom.removeEventListener('contextmenu', handleCtx)
      view.destroy()
      viewRef.current = null
    }
  }, [lang, prose]) // recreate on lang change

  // Sync external content changes (refresh) without recreating
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const cur = view.state.doc.toString()
    if (cur !== content) {
      // Replace only the changed middle so the cursor and scroll position
      // survive outside edits (preview text edits, an agent's write).
      const max = Math.min(cur.length, content.length)
      let from = 0, tail = 0
      while (from < max && cur.charCodeAt(from) === content.charCodeAt(from)) from++
      while (tail < max - from && cur.charCodeAt(cur.length - 1 - tail) === content.charCodeAt(content.length - 1 - tail)) tail++
      view.dispatch({ changes: { from, to: cur.length - tail, insert: content.slice(from, content.length - tail) } })
    }
  }, [content])

  useEffect(()=>{viewRef.current?.dispatch({effects:readonlyComp.current.reconfigure(EditorState.readOnly.of(readOnly))})},[readOnly])
  // Another face changes every line's height. CodeMirror measures once when it
  // starts, so it measures again now and once the face has loaded.
  useEffect(() => {
    if (!font) return
    viewRef.current?.requestMeasure()
    const first = font.split(',')[0].trim()
    if (first.startsWith('"')) void document.fonts?.load(`15px ${first}`).then(() => viewRef.current?.requestMeasure(), () => {})
  }, [font])
  useEffect(() => { viewRef.current?.dispatch({ effects: setLinked.of(linked?.line ?? null) }) }, [linked?.seq])
  useEffect(() => {
    const view = viewRef.current
    if (!view || !reveal) return
    const end = view.state.doc.length, from = Math.min(reveal.from, end), to = Math.min(reveal.to, end)
    view.dispatch({ selection: { anchor: from, head: to }, effects: EditorView.scrollIntoView(from, reveal.top ? { y: 'start', yMargin: 6 } : { y: 'center' }) })
    view.focus()
  }, [reveal?.seq])

  // Update memo highlights
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const ranges = (memos || []).map(m => ({ startLine: m.startLine, endLine: m.endLine }))
    view.dispatch({ effects: setMemosEffect.of(ranges) })
  }, [memos])

  return <div ref={containerRef} className={`cm-wrapper ${compact?'cm-cell-editor':''}${prose?' cm-prose':''}`} style={font ? {'--prose-font': font} as CSSProperties : undefined} />
}
