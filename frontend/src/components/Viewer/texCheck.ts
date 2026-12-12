/** What is wrong with a LaTeX source on its face, found as it is typed: an
 *  environment ended by another's \end or never ended, a brace or a math shift
 *  left open or closed without being opened. What TeX doesn't read (comments,
 *  `\iffalse … \fi`, verbatim, what follows \end{document}) is skipped, and a
 *  definition (\newcommand, \def, \newenvironment) may hold half of a pair.
 *  A file another one \inputs needs no \begin{document}, and its labels may be
 *  in other files, so neither is checked here: the compile log reports those. */

export interface TexProblem { from: number; to: number; message: string }

const RAW_ENVS = /^(verbatim\*?|Verbatim\*?|lstlisting|minted|comment|filecontents\*?)$/
const RAW_ARGS = new Set(['url', 'path', 'href'])   // a % or # in their first argument is text
const INLINE_CODE = new Set(['verb', 'lstinline'])
const DEFINITIONS = new Set(['newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'def', 'gdef', 'edef', 'xdef',
  'newenvironment', 'renewenvironment', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand',
  'NewDocumentEnvironment', 'RenewDocumentEnvironment', 'DeclareMathOperator'])
// In math, these take text: a $ inside their braces starts math again.
const TEXT_IN_MATH = new Set(['text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal', 'emph', 'mbox', 'hbox', 'fbox', 'intertext', 'shortintertext'])
const LIMIT = 50

type Env = {name: string; from: number; to: number; braces: number}
type Math = {open: string; close: string; from: number; to: number}

export function checkTex(src: string): TexProblem[] {
  const problems: TexProblem[] = []
  const report = (from: number, to: number, message: string) => { if (problems.length < LIMIT) problems.push({from, to, message}) }
  const lineOf = (at: number) => { let n = 1; for (let k = src.indexOf('\n'); k >= 0 && k < at; k = src.indexOf('\n', k + 1)) n++; return n }
  const envs: Env[] = []
  const braces: {at: number; def: boolean; math?: Math | null}[] = []   // math: what a text group inside math set aside
  let math: Math | null = null
  // After a definition command: its name comes first (1), then its arguments (2).
  let def: 0 | 1 | 2 = 0
  const inDef = () => braces.some(b => b.def)
  const closeBracesSince = (depth: number) => {
    for (const b of braces.splice(depth)) report(b.at, b.at + 1, '닫지 않은 {')
  }
  const endMath = () => { if (math) report(math.from, math.to, `닫지 않은 수식 ${math.open}`); math = null }
  let textGroup = false   // the next { is a text command's argument, inside math
  // Verbatim environments the file defines itself.
  const raw = new Set([...src.matchAll(/\\(?:DefineVerbatimEnvironment|lstnewenvironment|newtcblisting|NewTCBListing)\s*\{([^{}]+)\}/g)].map(m => m[1].trim()))
  // {name} right after a command, spaces allowed: its name and where it ends.
  const argument = (at: number) => {
    const m = /^\s*\{([^{}\n]*)\}/.exec(src.slice(at, at + 200))
    return m ? {name: m[1].trim(), end: at + m[0].length} : null
  }

  let i = 0
  while (i < src.length) {
    const c = src[i]
    if (c === '%') { const end = src.indexOf('\n', i); i = end < 0 ? src.length : end; continue }
    if (c === '\n' && /^\n[ \t]*\n/.test(src.slice(i, i + 80)) && math) { endMath(); i++; continue }   // a paragraph ends math
    if (def === 2 && !/[\s{[#\d*\\]/.test(c)) def = 0
    if (textGroup && c !== '{' && !/\s/.test(c)) textGroup = false
    if (c === '\\') {
      const word = /^\\([A-Za-z@]+)\*?/.exec(src.slice(i, i + 64))
      if (!word) {
        const next = src[i + 1] || ''
        if ((next === '(' || next === '[') && !inDef()) {
          if (math) report(i, i + 2, `수식 안의 \\${next}`)
          else math = {open: `\\${next}`, close: next === '(' ? '\\)' : '\\]', from: i, to: i + 2}
        } else if ((next === ')' || next === ']') && !inDef()) {
          if (math?.close === `\\${next}`) math = null
          else report(i, i + 2, `짝이 없는 \\${next}`)
        }
        i += 2
        continue
      }
      const name = word[1], after = i + word[0].length
      if (name === 'iffalse') {
        const fi = /\\fi(?![A-Za-z@])/g
        fi.lastIndex = after
        i = fi.exec(src) ? fi.lastIndex : src.length
        continue
      }
      if (INLINE_CODE.has(name)) {
        const delim = src[after] === '{' ? '}' : src[after]
        const end = delim ? src.indexOf(delim, after + 1) : -1
        i = end < 0 ? after : end + 1
        continue
      }
      if (RAW_ARGS.has(name) && /^\s*\{/.test(src.slice(after, after + 20))) {
        const open = src.indexOf('{', after), close = src.indexOf('}', open)
        if (close > open) { i = close + 1; continue }
      }
      if (DEFINITIONS.has(name)) { def = 1; i = after; continue }
      if (def === 1) { def = 2; i = after; continue }   // the name being defined
      def = 0
      if (math && TEXT_IN_MATH.has(name)) textGroup = true
      if ((name === 'begin' || name === 'end') && !inDef()) {
        const arg = argument(after)
        if (!arg) { i = after; continue }
        if (name === 'begin') {
          if (RAW_ENVS.test(arg.name) || raw.has(arg.name)) {
            const end = src.indexOf(`\\end{${arg.name}}`, arg.end)
            i = end < 0 ? src.length : end + `\\end{${arg.name}}`.length
            continue
          }
          envs.push({name: arg.name, from: i, to: arg.end, braces: braces.length})
        } else {
          const nameFrom = src.indexOf(arg.name, after)
          const at = envs.map(e => e.name).lastIndexOf(arg.name)
          if (at >= 0) {
            for (const open of envs.splice(at + 1)) report(open.from, open.to, `닫지 않은 환경: \\begin{${open.name}}`)
            const env = envs.pop()!
            closeBracesSince(env.braces)
            if (arg.name === 'document') { i = src.length; break }   // TeX stops reading here
          } else if (envs.length) {
            const open = envs.pop()!
            closeBracesSince(open.braces)
            report(nameFrom, nameFrom + arg.name.length, `\\end{${arg.name}}: 열린 환경은 ${lineOf(open.from)}행의 \\begin{${open.name}}입니다`)
          } else report(i, arg.end, `짝이 없는 \\end{${arg.name}}`)
        }
        i = arg.end
        continue
      }
      i = after
      continue
    }
    if (c === '[' && def === 2) {
      const end = src.indexOf(']', i)
      i = end < 0 ? i + 1 : end + 1
      continue
    }
    if (c === '{') {
      if (textGroup) { braces.push({at: i, def: def > 0 || inDef(), math}); math = null }
      else braces.push({at: i, def: def > 0 || inDef()})
      textGroup = false
      i++
      continue
    }
    if (c === '}') {
      const top = braces.pop()
      if (top?.math !== undefined) { endMath(); math = top.math }   // back to the math around the text
      if (!top) report(i, i + 1, '짝이 없는 }')
      else if (top.def && !inDef()) def = 2   // the next argument of the definition may follow
      i++
      continue
    }
    if (c === '$' && !inDef()) {
      const display = src[i + 1] === '$', token = display ? '$$' : '$'
      if (!math) math = {open: token, close: token, from: i, to: i + token.length}
      else if (math.close === token) math = null
      else report(i, i + token.length, `수식 ${math.open} 안의 ${token}`)
      i += token.length
      continue
    }
    i++
  }
  if (math) endMath()
  for (const open of envs) report(open.from, open.to, `닫지 않은 환경: \\begin{${open.name}}`)
  closeBracesSince(0)
  return problems.sort((a, b) => a.from - b.from)
}
