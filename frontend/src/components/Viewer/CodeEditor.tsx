import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightSpecialChars, drawSelection, dropCursor, rectangularSelection, crosshairCursor, Decoration, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { EditorState, type Extension, StateField, StateEffect, Compartment, Prec, Transaction, type Range } from '@codemirror/state'
import { defaultKeymap, history, historyKeymap, indentWithTab, insertNewline } from '@codemirror/commands'
import { search, searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import {bracketMatching, indentOnInput, indentUnit, foldGutter, foldKeymap, HighlightStyle, StreamLanguage, syntaxHighlighting, syntaxTree, type StreamParser} from '@codemirror/language'
import {autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap} from '@codemirror/autocomplete'
import {closeLintPanel, forEachDiagnostic, lintGutter, lintKeymap, openLintPanel, setDiagnosticsEffect} from '@codemirror/lint'
import {tags as t} from '@lezer/highlight'
import type { Memo, SelectionInfo } from './FileContent'
import {WAS_FOLDED, type Change} from './changeMarks'
import {lintFor, type LintKind} from './lint'
import {useToasts} from '../../toasts'
import {WorkbenchIcon} from '../WorkbenchIcon'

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

// Older names tabs were saved with (highlight.js's), and other spellings.
const ALIASES: Record<string, string> = {bash: 'shell', sh: 'shell', zsh: 'shell', ini: 'properties', makefile: 'shell', rmd: 'markdown', matlab: 'octave'}
// Languages with a full parser; the rest come from CodeMirror's legacy modes, loaded when a file needs one.
function getLangExt(lang: string): Extension {
  switch (ALIASES[lang] || lang) {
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
    // The package's own linter wanted \begin{document} in every \input file and
    // the \label of every \ref in the same file; lint.ts checks LaTeX instead.
    case 'latex': case 'tex': case 'sty': case 'cls': case 'bib': return latex({enableLinting: false})
    default: return []
  }
}

// Their types come from @codemirror/streamparser, the same shape as @codemirror/language's.
type Parser = StreamParser<unknown>
const LEGACY: Record<string, () => Promise<unknown>> = {
  shell: () => import('@codemirror/legacy-modes/mode/shell').then(m => m.shell),
  toml: () => import('@codemirror/legacy-modes/mode/toml').then(m => m.toml),
  properties: () => import('@codemirror/legacy-modes/mode/properties').then(m => m.properties),
  dockerfile: () => import('@codemirror/legacy-modes/mode/dockerfile').then(m => m.dockerFile),
  r: () => import('@codemirror/legacy-modes/mode/r').then(m => m.r),
  julia: () => import('@codemirror/legacy-modes/mode/julia').then(m => m.julia),
  octave: () => import('@codemirror/legacy-modes/mode/octave').then(m => m.octave),
  modelica: () => import('@codemirror/legacy-modes/mode/modelica').then(m => m.modelica),
  fortran: () => import('@codemirror/legacy-modes/mode/fortran').then(m => m.fortran),
  lua: () => import('@codemirror/legacy-modes/mode/lua').then(m => m.lua),
  perl: () => import('@codemirror/legacy-modes/mode/perl').then(m => m.perl),
  ruby: () => import('@codemirror/legacy-modes/mode/ruby').then(m => m.ruby),
  swift: () => import('@codemirror/legacy-modes/mode/swift').then(m => m.swift),
  kotlin: () => import('@codemirror/legacy-modes/mode/clike').then(m => m.kotlin),
  scala: () => import('@codemirror/legacy-modes/mode/clike').then(m => m.scala),
  csharp: () => import('@codemirror/legacy-modes/mode/clike').then(m => m.csharp),
  dart: () => import('@codemirror/legacy-modes/mode/clike').then(m => m.dart),
  haskell: () => import('@codemirror/legacy-modes/mode/haskell').then(m => m.haskell),
  erlang: () => import('@codemirror/legacy-modes/mode/erlang').then(m => m.erlang),
  clojure: () => import('@codemirror/legacy-modes/mode/clojure').then(m => m.clojure),
  protobuf: () => import('@codemirror/legacy-modes/mode/protobuf').then(m => m.protobuf),
  powershell: () => import('@codemirror/legacy-modes/mode/powershell').then(m => m.powerShell),
  vhdl: () => import('@codemirror/legacy-modes/mode/vhdl').then(m => m.vhdl),
  verilog: () => import('@codemirror/legacy-modes/mode/verilog').then(m => m.verilog),
  tcl: () => import('@codemirror/legacy-modes/mode/tcl').then(m => m.tcl),
  groovy: () => import('@codemirror/legacy-modes/mode/groovy').then(m => m.groovy),
  sas: () => import('@codemirror/legacy-modes/mode/sas').then(m => m.sas),
  nginx: () => import('@codemirror/legacy-modes/mode/nginx').then(m => m.nginx),
  cmake: () => import('@codemirror/legacy-modes/mode/cmake').then(m => m.cmake),
  diff: () => import('@codemirror/legacy-modes/mode/diff').then(m => m.diff),
}
const legacyLanguage = (lang: string) => LEGACY[ALIASES[lang] || lang]

// The file's own indentation: tabs, or the step its indented lines most often
// take (2, 3, 4 or 8 spaces); a new file gets its language's custom.
const FOUR = new Set(['python', 'py', 'rust', 'java', 'cpp', 'c', 'csharp', 'kotlin', 'scala', 'swift', 'julia', 'octave', 'fortran', 'php', 'perl', 'dart'])
export function detectIndent(text: string, lang: string) {
  let tabs = 0, spaces = 0, previous = 0
  const steps = new Map<number, number>()
  for (const line of text.split('\n', 4000)) {
    const lead = /^([ \t]*)\S/.exec(line)?.[1]
    if (lead === undefined) continue
    if (lead.startsWith('\t')) { tabs++; continue }
    const width = lead.length, step = width - previous
    previous = width
    if (!width) continue
    spaces++
    if (step > 0 && step <= 8) steps.set(step, (steps.get(step) || 0) + 1)
  }
  if (tabs > spaces) return '\t'
  let best = 0, count = 0
  for (const [step, n] of steps) if ([2, 3, 4, 8].includes(step) && n > count) { best = step; count = n }
  return ' '.repeat(best || (FOUR.has(lang) ? 4 : 2))
}

// The editor in the app's own colours (index.css): the page's grey, its text,
// and the code colours (--syn-*) every editor, preview and code block shares.
const editorTheme = EditorView.theme({
  '&': {color: 'var(--syn-text)', backgroundColor: 'var(--bg-primary)'},
  '.cm-content': {caretColor: 'var(--text-primary)'},
  '.cm-cursor, .cm-dropCursor': {borderLeftColor: 'var(--text-primary)'},
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {backgroundColor: 'rgba(47, 116, 232, 0.3)'},
  '.cm-activeLine': {backgroundColor: 'rgba(255, 255, 255, 0.03)'},
  '.cm-activeLineGutter': {backgroundColor: 'transparent', color: 'var(--text-secondary)'},
  '.cm-gutters': {backgroundColor: 'var(--bg-primary)', color: 'var(--syn-faint)', border: 'none'},
  '.cm-foldPlaceholder': {backgroundColor: 'var(--soft-fill)', border: 'none', borderRadius: 'var(--radius-xs)', color: 'var(--text-secondary)', padding: '0 4px'},
  '.cm-searchMatch': {backgroundColor: 'rgba(232, 176, 79, 0.2)', outline: '1px solid rgba(232, 176, 79, 0.45)'},
  '.cm-searchMatch.cm-searchMatch-selected': {backgroundColor: 'rgba(232, 176, 79, 0.42)'},
  '.cm-selectionMatch': {backgroundColor: 'rgba(255, 255, 255, 0.07)'},
  '&.cm-focused .cm-matchingBracket': {backgroundColor: 'rgba(255, 255, 255, 0.1)', outline: '1px solid rgba(255, 255, 255, 0.16)'},
  '&.cm-focused .cm-nonmatchingBracket': {backgroundColor: 'rgba(242, 114, 114, 0.2)'},
  '.cm-panels': {backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)'},
  '.cm-panels.cm-panels-top': {borderBottom: '1px solid var(--line)'},
  '.cm-panels.cm-panels-bottom': {borderTop: '1px solid var(--line)'},
  '.cm-tooltip': {backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--line-strong)', borderRadius: 'var(--radius)', boxShadow: 'var(--shadow-pop)', overflow: 'hidden'},
  '.cm-tooltip .cm-tooltip-arrow:before': {borderTopColor: 'transparent', borderBottomColor: 'transparent'},
  '.cm-tooltip .cm-tooltip-arrow:after': {borderTopColor: 'var(--bg-secondary)', borderBottomColor: 'var(--bg-secondary)'},
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)'},
  // A problem: a wavy line under it, a dot beside its line number, a card on hover.
  '.cm-lintRange': {backgroundImage: 'none', paddingBottom: '0', textDecorationLine: 'underline', textDecorationStyle: 'wavy', textDecorationThickness: '1px', textUnderlineOffset: '3px', textDecorationSkipInk: 'none'},
  '.cm-lintRange-error': {textDecorationColor: 'var(--lint-error)'},
  '.cm-lintRange-warning': {textDecorationColor: 'var(--lint-warning)'},
  '.cm-lintRange-info, .cm-lintRange-hint': {textDecorationColor: 'var(--lint-info)'},
  '.cm-lintRange-active': {backgroundColor: 'rgba(255, 255, 255, 0.06)'},
  '.cm-gutter-lint': {width: '14px'},
  '.cm-gutter-lint .cm-gutterElement': {padding: '0', display: 'flex', alignItems: 'center', justifyContent: 'center'},
  '.cm-lint-marker, .cm-lint-marker-error, .cm-lint-marker-warning, .cm-lint-marker-info': {content: 'normal', width: '7px', height: '7px', borderRadius: '50%'},
  '.cm-lint-marker-error': {backgroundColor: 'var(--lint-error)'},
  '.cm-lint-marker-warning': {backgroundColor: 'var(--lint-warning)'},
  '.cm-lint-marker-info': {backgroundColor: 'var(--lint-info)'},
  '.cm-tooltip-lint': {padding: '2px 0', maxWidth: 'min(480px, 90vw)'},
  '.cm-diagnostic': {padding: '6px 12px', borderLeft: 'none', fontFamily: 'var(--font-sans)', fontSize: 'var(--fs-sm)', lineHeight: '1.5'},
  '.cm-diagnosticText::before': {fontWeight: '600', marginRight: '8px'},
  '.cm-diagnostic-error .cm-diagnosticText::before': {content: '"오류"', color: 'var(--lint-error)'},
  '.cm-diagnostic-warning .cm-diagnosticText::before': {content: '"경고"', color: 'var(--lint-warning)'},
  '.cm-diagnostic-info .cm-diagnosticText::before, .cm-diagnostic-hint .cm-diagnosticText::before': {content: '"참고"', color: 'var(--lint-info)'},
  '.cm-diagnosticSource': {fontSize: 'var(--fs-xs)', color: 'var(--text-muted)', opacity: '1'},
  '.cm-diagnosticAction': {backgroundColor: 'var(--soft-fill)', color: 'var(--text-primary)', border: 'none', borderRadius: 'var(--radius-sm)', padding: '2px 10px', font: 'inherit', fontSize: 'var(--fs-xs)', marginLeft: '8px', cursor: 'pointer'},
  '.cm-diagnosticAction:hover': {backgroundColor: 'var(--soft-fill-hover)'},
  '.cm-panel.cm-panel-lint ul': {maxHeight: '30vh'},
  '.cm-panel.cm-panel-lint ul [aria-selected]': {backgroundColor: 'var(--bg-hover)'},
  '.cm-panel.cm-panel-lint ul:focus [aria-selected]': {backgroundColor: 'var(--selection-bg)', color: 'var(--text-primary)'},
  '.cm-panel.cm-panel-lint button[name=close]': {width: '24px', height: '24px', top: '4px', right: '6px', fontSize: '0', borderRadius: 'var(--radius-sm)', cursor: 'pointer',
    background: 'center / 14px no-repeat url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 20 20\' fill=\'none\' stroke=\'%238b8b94\' stroke-width=\'1.6\' stroke-linecap=\'round\'%3E%3Cpath d=\'m5.5 5.5 9 9m0-9-9 9\'/%3E%3C/svg%3E")'},
  '.cm-panel.cm-panel-lint button[name=close]:hover': {backgroundColor: 'var(--ghost-hover)'},
  // A LaTeX source's math and the keys of its \label, \ref and \cite (texMarks).
  '.cm-tex-math': {color: 'var(--syn-function)'},
  '.cm-tex-key': {color: 'var(--syn-string)'},
}, {dark: true})

// Code: keywords blue (the accent's family), names of functions gold, types teal,
// strings green, numbers orange, comments grey; plain names stay text.
const codeHighlight = HighlightStyle.define([
  {tag: [t.keyword, t.modifier, t.self, t.tagName], color: 'var(--syn-keyword)'},
  {tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName], color: 'var(--syn-function)'},
  {tag: t.heading, color: 'var(--syn-function)', fontWeight: '650'},
  {tag: [t.className, t.typeName, t.namespace, t.attributeName, t.standard(t.variableName)], color: 'var(--syn-type)'},
  {tag: [t.string, t.regexp, t.inserted, t.url, t.monospace, t.labelName], color: 'var(--syn-string)'},
  {tag: [t.number, t.bool, t.null, t.atom, t.escape, t.meta, t.annotation, t.constant(t.variableName), t.special(t.variableName), t.color, t.unit], color: 'var(--syn-number)'},
  {tag: t.comment, color: 'var(--syn-comment)', fontStyle: 'italic'},
  {tag: [t.operator, t.punctuation, t.bracket, t.separator, t.derefOperator], color: 'var(--syn-punct)'},
  {tag: [t.processingInstruction, t.contentSeparator], color: 'var(--syn-faint)'},
  {tag: t.link, color: 'var(--accent-text)', textDecoration: 'underline'},
  {tag: t.strong, fontWeight: '700'},
  {tag: t.emphasis, fontStyle: 'italic'},
  {tag: t.strikethrough, textDecoration: 'line-through'},
  {tag: [t.deleted, t.invalid], color: 'var(--red)'},
])

// A LaTeX document's source is mostly prose: its text keeps the page's text
// colour. Commands are blue, environments teal, math gold, \label/\ref/\cite
// keys green (texMarks); braces and the like step back.
const proseHighlight = HighlightStyle.define([
  {tag: [t.keyword, t.definitionKeyword, t.heading, t.strong, t.emphasis, t.monospace], color: 'var(--syn-keyword)'},
  {tag: t.className, color: 'var(--syn-type)'},
  {tag: t.processingInstruction, color: 'var(--syn-function)'},
  {tag: [t.bracket, t.operator, t.punctuation, t.invalid], color: 'var(--syn-faint)'},
  {tag: [t.string, t.meta], color: 'var(--syn-string)'},
  {tag: t.comment, color: 'var(--syn-comment)', fontStyle: 'italic'},
])
// Math and reference keys are whole spans of the tree, not single tokens.
const mathMark = Decoration.mark({class: 'cm-tex-math'}), keyMark = Decoration.mark({class: 'cm-tex-key'})
const KEY_ARGUMENTS = new Set(['LabelArgument', 'RefArgument', 'BibKeyArgument'])
function texMarkSet(view: EditorView) {
  const marks: Range<Decoration>[] = []
  for (const {from, to} of view.visibleRanges) {
    syntaxTree(view.state).iterate({from, to, enter: node => {
      if (node.name === 'Math') { if (node.to > node.from) marks.push(mathMark.range(node.from, node.to)); return false }
      if (!KEY_ARGUMENTS.has(node.name)) return
      const key = node.node.getChild('ShortTextArgument')?.getChild('ShortArg')
      if (key && key.to > key.from) marks.push(keyMark.range(key.from, key.to))
      return false
    }})
  }
  return Decoration.set(marks, true)
}
const texMarks = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = texMarkSet(view) }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = texMarkSet(update.view)
  }
}, {decorations: plugin => plugin.decorations})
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

// Where the file changed outside the tab (changeMarks): its lines marked, the
// words that are new stronger, and above them what they replaced, to put back.
const changedLine = Decoration.line({class: 'cm-changed-line'})
const changedWord = Decoration.mark({class: 'cm-changed-word'})
class WasWidget extends WidgetType {
  constructor(readonly change: Change, readonly now: string) { super() }
  eq(other: WasWidget) { return other.change.was === this.change.was && other.now === this.now }
  toDOM(view: EditorView) {
    const {was, removed} = this.change
    const box = document.createElement('div')
    box.className = 'cm-change-was'
    const head = box.appendChild(document.createElement('div'))
    head.className = 'cm-change-was-head'
    const lines = was.replace(/\n$/, '').split('\n').length
    head.appendChild(document.createElement('span')).textContent = this.now ? '바뀌기 전' : `지운 줄 ${lines}개`
    const text = document.createElement('div')
    text.className = 'cm-change-was-text'
    let at = 0
    for (const r of removed) {
      text.append(was.slice(at, r.from))
      text.appendChild(document.createElement('del')).textContent = was.slice(r.from, r.to)
      at = r.to
    }
    text.append(was.slice(at).replace(/\n$/, ''))
    const button = (label: string, title: string, run: () => void) => {
      const b = head.appendChild(document.createElement('button'))
      b.type = 'button'; b.textContent = label; b.title = title
      b.addEventListener('mousedown', e => e.preventDefault())
      b.addEventListener('click', run)
      return b
    }
    if (lines > WAS_FOLDED) {
      text.hidden = true
      const fold = button('펼치기', '바뀌기 전 내용을 펼치거나 접습니다', () => {
        text.hidden = !text.hidden
        fold.textContent = text.hidden ? '펼치기' : '접기'
        view.requestMeasure()
      })
    }
    if (!view.state.readOnly) button('되돌리기', '이 자리를 바뀌기 전 내용으로 되돌립니다. 되돌리기도 실행 취소할 수 있습니다', () => {
      const from = view.posAtDOM(box), to = from + this.now.length
      if (view.state.sliceDoc(from, to) !== this.now) return   // changed since it was marked
      view.dispatch({changes: {from, to, insert: was}, userEvent: 'input.revert'})
    })
    box.appendChild(text)
    return box
  }
  ignoreEvent() { return true }
}
const setChanges = StateEffect.define<Change[]>()
const changesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) if (e.is(setChanges)) {
      const doc = tr.state.doc, marks: Range<Decoration>[] = []
      for (const c of e.value) {
        const from = Math.min(c.from, doc.length), to = Math.min(c.to, doc.length)
        if (c.was) {
          const line = doc.lineAt(from)
          marks.push(Decoration.widget({widget: new WasWidget(c, doc.sliceString(from, to)), block: true, side: -1}).range(line.from))
        }
        for (let pos = from; pos < to;) {
          const line = doc.lineAt(pos)
          marks.push(changedLine.range(line.from))
          pos = line.to + 1
        }
        for (const w of c.words) if (w.to > w.from && w.to <= doc.length) marks.push(changedWord.range(w.from, w.to))
      }
      return Decoration.set(marks, true)
    }
    return deco.map(tr.changes)
  },
  provide: f => EditorView.decorations.from(f),
})

// Memo line highlight decoration
const memoLineDeco = Decoration.line({ class: 'cm-memo-line' })
const setMemosEffect = StateEffect.define<{ startLine: number; endLine: number }[]>()

/** The lines memos mark, in order, each once. A memo on a passage picked in the
 *  rendered view has no lines (0–0), and a file can have shrunk under one: asking
 *  the document for a line it doesn't have throws, and took the whole page down. */
export function memoLines(memos: {startLine: number; endLine: number}[], lines: number) {
  const marked = new Set<number>()
  for (const m of memos) {
    for (let l = Math.max(1, m.startLine); l <= Math.min(lines, m.endLine); l++) marked.add(l)
  }
  return [...marked].sort((a, b) => a - b)
}

const memoField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    for (const e of tr.effects) {
      if (e.is(setMemosEffect)) {
        return Decoration.set(memoLines(e.value, tr.state.doc.lines).map(l => memoLineDeco.range(tr.state.doc.line(l).from)))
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
  lint?: { kind: LintKind; path: string; local: boolean }   // mark problems as the file is edited (lint.ts)
  problemsSlot?: HTMLElement | null   // where the count of problems goes, in the file's toolbar
  changes?: Change[]   // where the file changed outside the tab since the reader looked (ranges of `content`)
}

export function CodeEditor({ content, lang, memos, onChange, onSave, onContextMenu, viewState, onViewChange, readOnly=false, onRun, compact=false, prose=false, font, onTop, onCaretClick, linked, ariaLabel, reveal, lint, problemsSlot, changes }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const readonlyComp=useRef(new Compartment())
  const [problems, setProblems] = useState({errors: 0, warnings: 0})
  const cbRef = useRef({ onChange, onSave, onContextMenu, onViewChange, onRun, onTop, onCaretClick })
  cbRef.current = { onChange, onSave, onContextMenu, onViewChange, onRun, onTop, onCaretClick }

  // Recreate editor when lang changes (tab switch)
  useEffect(() => {
    if (!containerRef.current) return

    // Font size: Ctrl+= / Ctrl+- / Ctrl+0, persisted. Reconfigured via compartment.
    // Prose starts at the reading size (--fs-content) and keeps its own.
    const fontComp = new Compartment(), languageComp = new Compartment()
    const fontKey = prose ? 'agentboard.cmFont.prose' : 'agentboard.cmFont', baseFs = prose ? 15 : 13
    const readFs = () => { const n = parseInt(localStorage.getItem(fontKey) || String(baseFs), 10); return isNaN(n) ? baseFs : Math.min(24, Math.max(9, n)) }
    const fontTheme = (fs: number) => EditorView.theme({ '&': { fontSize: `${fs}px` } })
    const setFs = (n: number) => {
      const fs = Math.min(24, Math.max(9, n))
      localStorage.setItem(fontKey, String(fs))
      viewRef.current?.dispatch({ effects: fontComp.reconfigure(fontTheme(fs)) })
    }

    const extensions: Extension[] = [
      ...(lint ? [lintGutter(), lintFor(lint.kind, lint.path, lint.local), keymap.of(lintKeymap)] : []),
      lineNumbers(),
      bracketMatching(), ...(compact ? [] : [indentOnInput()]), foldGutter(),
      ...(compact ? [Prec.highest(keymap.of([{key:'Enter',run:view=>{if(!view.state.readOnly)insertNewline(view);return true}}]))] : []),
      readonlyComp.current.of(EditorState.readOnly.of(readOnly)),
      EditorView.contentAttributes.of({'aria-label':ariaLabel||'코드 편집기'}),
      highlightActiveLine(),
      highlightSpecialChars(),
      history(),
      drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true), rectangularSelection(), crosshairCursor(),
      closeBrackets(),
      // LaTeX brings its own completions; elsewhere the language's (Python's names, HTML's tags, CSS's properties).
      ...(/^(latex|tex|sty|cls|bib)$/.test(lang) ? [] : [autocompletion({activateOnTyping: !compact})]),
      indentUnit.of(detectIndent(content, ALIASES[lang] || lang)), EditorState.tabSize.of(4),
      search({ top: true }),
      highlightSelectionMatches(),
      fontComp.of(fontTheme(readFs())),
      keymap.of([
        {key: 'Shift-Enter',run:()=>{if(!cbRef.current.onRun)return false;if(!viewRef.current?.state.readOnly)cbRef.current.onRun();return true}},
        {key: 'Ctrl-Enter',run:()=>{if(!cbRef.current.onRun)return false;if(!viewRef.current?.state.readOnly)cbRef.current.onRun();return true}},
        ...closeBracketsKeymap,
        ...completionKeymap,
        indentWithTab,
        ...searchKeymap,   // Ctrl+F find, Ctrl+H replace, F3 next, Ctrl+Alt+G go to line
        ...defaultKeymap,   // Ctrl+/ comment, Alt+↑/↓ move lines, Ctrl+D select next
        ...historyKeymap,
        ...foldKeymap,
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
        if (update.transactions.some(tr => tr.effects.some(e => e.is(setDiagnosticsEffect)))) {
          let errors = 0, warnings = 0
          forEachDiagnostic(update.state, d => { if (d.severity === 'error') errors++; else if (d.severity === 'warning') warnings++ })
          setProblems(p => p.errors === errors && p.warnings === warnings ? p : {errors, warnings})
        }
        if (update.selectionSet) cbRef.current.onViewChange?.({editorScroll: update.view.scrollDOM.scrollTop, cursor: update.state.selection.main.head})
      }),
      editorTheme,
      ...(prose ? [syntaxHighlighting(proseHighlight), texHeadings, texMarks] : [syntaxHighlighting(codeHighlight)]),
      // A notebook cell scrolls with the page: keep the caret out from under the sticky notebook toolbar.
      ...(compact ? [EditorView.scrollMargins.of(view => {
        const head = view.dom.closest('.nb-interactive')?.querySelector('.nb-head')?.getBoundingClientRect()
        return head && head.bottom > view.scrollDOM.getBoundingClientRect().top ? {top: head.height} : null
      })] : []),
      ...(compact && lang !== 'markdown' ? [] : [EditorView.lineWrapping]),
      languageComp.of(getLangExt(lang)),
      memoField,
      linkedField,
      changesField,
    ]

    const view = new EditorView({
      state: EditorState.create({ doc: content, extensions, selection: {anchor: Math.min(content.length, viewState?.cursor || 0)} }),
      parent: containerRef.current,
    })
    viewRef.current = view
    void legacyLanguage(lang)?.().then(parser => {
      if (viewRef.current === view) view.dispatch({effects: languageComp.reconfigure(StreamLanguage.define(parser as Parser))})
    }).catch(() => {})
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
  }, [lang, prose, lint?.kind, lint?.path, lint?.local]) // recreate on lang change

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
      // Not an undo step: Ctrl+Z must not take back an agent's write (or the
      // text a notebook cell inherited from the cell above it).
      view.dispatch({ changes: { from, to: cur.length - tail, insert: content.slice(from, content.length - tail) }, annotations: Transaction.addToHistory.of(false) })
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
  // After the text above has caught up: the ranges name `content`. A new editor (another language) gets them too.
  useEffect(() => {
    const view = viewRef.current
    if (view && (changes?.length || view.state.field(changesField).size) && view.state.doc.toString() === content) view.dispatch({ effects: setChanges.of(changes || []) })
  }, [changes, lang, prose, lint?.kind, lint?.path, lint?.local])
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

  const count = problems.errors + problems.warnings
  // 정렬: JSON at the file's own indentation, Python as ruff format lays it out. One undo step.
  const tidy = async () => {
    const view = viewRef.current
    if (!view || view.state.readOnly || !lint) return
    const before = view.state.doc.toString()
    let after: string
    if (lint.kind === 'json') {
      try { after = JSON.stringify(JSON.parse(before), null, view.state.facet(indentUnit)) + (before.endsWith('\n') ? '\n' : '') }
      catch { useToasts.getState().push('JSON 오류가 있어 정렬하지 못했습니다. 표시된 곳을 먼저 고쳐 주세요.'); return }
    } else {
      const res = await fetch('/api/format', {method: 'POST', headers: {'Content-Type': 'application/json'}, credentials: 'include', body: JSON.stringify({path: lint.path, content: before})})
        .then(r => r.json()).catch(() => ({error: '정렬하지 못했습니다. 연결을 확인해 주세요.'}))
      if (typeof res?.content !== 'string') { useToasts.getState().push(res?.error || '정렬하지 못했습니다.'); return }
      after = res.content
    }
    if (view.state.doc.toString() !== before || after === before) return   // typed meanwhile, or nothing to do
    const max = Math.min(before.length, after.length)
    let from = 0, tail = 0
    while (from < max && before.charCodeAt(from) === after.charCodeAt(from)) from++
    while (tail < max - from && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++
    view.dispatch({changes: {from, to: before.length - tail, insert: after.slice(from, after.length - tail)}})
  }
  return <>
    <div ref={containerRef} className={`cm-wrapper ${compact?'cm-cell-editor':''}${prose?' cm-prose':''}`} style={font ? {'--prose-font': font} as CSSProperties : undefined} />
    {problemsSlot && !readOnly && (lint?.kind === 'json' || lint?.kind === 'python') && createPortal(
      <button type="button" className="doc-tool with-icon" onClick={() => void tidy()}
        title={lint.kind === 'json' ? 'JSON을 들여쓰기에 맞춰 정렬합니다 (Ctrl+Z로 되돌림)' : 'ruff format으로 코드를 정렬합니다. 프로젝트 설정을 따릅니다 (Ctrl+Z로 되돌림)'}>
        <WorkbenchIcon name="tidy"/>정렬
      </button>, problemsSlot)}
    {problemsSlot && count > 0 && createPortal(
      <button type="button" className="doc-tool doc-problems" aria-label={`문제 목록: 오류 ${problems.errors}개, 경고 ${problems.warnings}개`}
        title="문제 목록을 열고 닫습니다 (F8: 다음 문제)"
        onClick={() => { const view = viewRef.current; if (view && !closeLintPanel(view)) openLintPanel(view) }}>
        {problems.errors > 0 && <span className="doc-problem doc-problem-error">{problems.errors}</span>}
        {problems.warnings > 0 && <span className="doc-problem doc-problem-warning">{problems.warnings}</span>}
      </button>, problemsSlot)}
  </>
}
