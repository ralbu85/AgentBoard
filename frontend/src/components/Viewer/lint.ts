import {linter, type Diagnostic} from '@codemirror/lint'
import type {Text} from '@codemirror/state'
import {ensureSyntaxTree} from '@codemirror/language'
import {jsonParseLinter} from '@codemirror/lang-json'
import {checkTex} from './texCheck'

/** What the editor marks as a problem while a file is edited. Python goes to
 *  ruff on the server as the tab holds it (the project's own settings apply).
 *  A LaTeX source is checked for its pairs as it is typed (texCheck), and gets
 *  what its last compile reported, placed by the server on its lines as they
 *  are now. JSON is parsed; JavaScript, TypeScript, CSS, YAML and HTML show
 *  where their parser found a syntax error. */

export type LintKind = 'python' | 'tex' | 'json' | 'syntax'
type Edit = {row: number; col: number; endRow: number; endCol: number; content: string}
type Finding = Omit<Edit, 'content'> & {code: string; message: string; severity: 'error' | 'warning'; fix?: {message: string; edits: Edit[]}}
type LogIssue = {line: number; severity: 'error' | 'warning'; message: string; token: string}

const post = async (url: string, body: object) => {
  try {
    const res = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, credentials: 'include',
      body: JSON.stringify(body), signal: AbortSignal.timeout?.(15_000)})
    return res.ok ? await res.json() : null
  } catch { return null }
}

/** A row and column counted from 1, the column in characters (ruff's way), as a position in `doc`. */
export function place(doc: Text, row: number, col: number) {
  if (row > doc.lines) return doc.length
  const line = doc.line(Math.max(1, row))
  let pos = line.from, n = 1
  for (const ch of line.text) {
    if (n >= col) break
    pos += ch.length
    n++
  }
  return Math.min(pos, line.to)
}

let ruffMissing = false   // this server has no ruff: stop asking

const python = (path: string) => linter(async view => {
  if (ruffMissing) return []
  const doc = view.state.doc
  const found = await post('/api/lint', {path, content: doc.toString()})
  if (found?.available === false) ruffMissing = true
  if (!Array.isArray(found?.findings)) return []
  return (found.findings as Finding[]).map(f => {
    const from = place(doc, f.row, f.col)
    const problem: Diagnostic = {from, to: Math.max(from, place(doc, f.endRow, f.endCol)), severity: f.severity, message: f.message, source: `ruff ${f.code}`}
    const fix = f.fix
    if (fix) problem.actions = [{name: '고치기', apply: v => {
      if (v.state.doc !== doc) return   // the text moved on; the next check offers it again
      v.dispatch({changes: fix.edits.map(e => ({from: place(doc, e.row, e.col), to: place(doc, e.endRow, e.endCol), insert: e.content}))})
    }}]
    return problem
  })
}, {delay: 500})

/** `log`: the file is on this machine, where its compile's .log can be read. */
const tex = (path: string, log: boolean) => linter(async view => {
  const doc = view.state.doc, text = doc.toString()
  const own: Diagnostic[] = checkTex(text).map(p => ({...p, severity: 'error', source: '짝 검사'}))
  const reported = log ? await post('/api/tex-log', {path, content: text}) : null
  const seen = new Set(own.map(p => `${p.from} ${p.message}`))
  const logged = (Array.isArray(reported?.issues) ? reported.issues as LogIssue[] : []).flatMap((issue): Diagnostic[] => {
    if (issue.line < 1 || issue.line > doc.lines) return []
    const line = doc.line(issue.line)
    const at = issue.token ? line.text.indexOf(issue.token) : -1
    const from = line.from + (at >= 0 ? at : line.text.search(/\S|$/))
    const problem: Diagnostic = {from, to: at >= 0 ? from + issue.token.length : line.to, severity: issue.severity, message: issue.message, source: '마지막 컴파일 로그'}
    return seen.has(`${problem.from} ${problem.message}`) ? [] : [problem]
  })
  return [...own, ...logged].sort((a, b) => a.from - b.from)
}, {delay: 600})

// Where the language's own parser gave up: an error node of the full tree.
// Adjacent ones are one problem; a tree not finished in 300 ms is left alone.
const syntax = linter(view => {
  const tree = ensureSyntaxTree(view.state, view.state.doc.length, 300)
  if (!tree) return []
  const problems: Diagnostic[] = []
  tree.iterate({enter: node => {
    if (!node.type.isError || problems.length >= 50) return
    const last = problems[problems.length - 1], from = node.from, to = Math.max(node.to, Math.min(from + 1, view.state.doc.length))
    if (last && from <= last.to + 1) { last.to = Math.max(last.to, to); return }
    problems.push({from, to, severity: 'error', message: '문법 오류: 여기서 읽을 수 없습니다', source: '문법 검사'})
  }})
  return problems
}, {delay: 500})

// JSON.parse's own message, said once in Korean.
const jsonLint = jsonParseLinter()
const json = linter(view => jsonLint(view).map(d => ({...d, message: `JSON 오류: ${d.message}`, source: 'JSON'})), {delay: 500})

export const lintFor = (kind: LintKind, path: string, local: boolean) =>
  kind === 'python' ? python(path) : kind === 'tex' ? tex(path, local) : kind === 'json' ? json : syntax

/** The kind of lint a file gets, if any. */
export function lintKind(name: string): LintKind | undefined {
  if (/\.pyi?$/i.test(name)) return 'python'
  if (/\.tex$/i.test(name)) return 'tex'
  if (/\.(json|geojson)$/i.test(name)) return 'json'
  if (/\.([cm]?[jt]sx?|css|ya?ml|html?)$/i.test(name)) return 'syntax'
  return undefined
}
