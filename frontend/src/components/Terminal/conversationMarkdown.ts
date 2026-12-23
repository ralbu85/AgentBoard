import katex from 'katex'
import {Marked, type TokenizerAndRendererExtension} from 'marked'
import {finishHtml} from '../../markdown'
import {linkedFile} from './fileNames'

/** An agent's message as Markdown, its math as agents write it: `$…$` and `$$…$$`
 *  (Claude, Gemini), `\(…\)` and `\[…\]` (Codex). Math leaves the parse as numbered
 *  placeholders and `putMath` sets KaTeX's markup in after the log's markup has been
 *  cleaned, which takes every style and svg: KaTeX places fractions, scripts and spacing
 *  with inline styles and draws roots and arrows in SVG. A dollar amount is not math
 *  (`$5 and $10`), one tilde is not a strikethrough (`1~3`), and a `|` inside math
 *  doesn't split a table's cells. A link to a file keeps the file's name as data:
 *  the cleaning takes its address (`file:///…`). */

export interface MathPiece {tex: string; display: boolean}

// $…$ opens before a non-space and closes after one (Pandoc's rule), and before a digit
// only when it holds TeX: $1,000–$2,000 is money, $\pm$0.5 is math.
// Inline math never holds a backtick, so it doesn't run into code (`$5, \`$HOME\``).
const DOLLAR = /^\$(?=\S)((?:\\.|[^\\\n$`])*?(?:\\.|[^\s\\$`]))\$/
const DOLLARS = /^\$\$((?:\\.|[^\\\n$`])+?)\$\$/
const PAREN = /^\\\(((?:\\(?!\))[^\n`]|[^\\\n`])+?)\\\)/
// A display on lines of its own; TeX ends a display at a blank line.
const BLOCKS = [/^ {0,3}\$\$((?:\\[\s\S]|[^\\$])+?)\$\$[ \t]*(?:\n+|$)/, /^ {0,3}\\\[((?:\\(?!\])[\s\S]|[^\\])+?)\\\][ \t]*(?:\n+|$)/]

function inlineMath(src: string) {
  const found = DOLLARS.exec(src)
  if (found) return {raw: found[0], tex: found[1], display: true}
  const dollar = DOLLAR.exec(src)
  const one = dollar && (dollar[1].includes('\\') || !/\d/.test(src.charAt(dollar[0].length))) ? dollar : PAREN.exec(src)
  if (one) return {raw: one[0], tex: one[1], display: false}
}

function blockMath(src: string) {
  for (const rule of BLOCKS) {
    const found = rule.exec(src)
    if (found && !/\n[ \t]*\n/.test(found[1])) return {raw: found[0], tex: found[1]}
  }
}

let pieces: MathPiece[] = []
const place = (tex: string, display: boolean) => `<span data-math="${pieces.push({tex: tex.trim(), display}) - 1}"></span>`

const extensions: TokenizerAndRendererExtension[] = [{
  name: 'chatMath',
  level: 'inline',
  start(src) {
    for (const at of src.matchAll(/\$|\\\(/g)) if (inlineMath(src.slice(at.index))) return at.index
  },
  tokenizer(src) {
    const found = inlineMath(src)
    if (found) return {type: 'chatMath', ...found}
  },
  renderer: token => place(token.tex, token.display),
}, {
  name: 'chatMathBlock',
  level: 'block',
  // Also where a paragraph stops: a display often follows its sentence's line with no blank line.
  start(src) {
    for (const at of src.matchAll(/^ {0,3}(?:\$\$|\\\[)/gm)) if (blockMath(src.slice(at.index))) return at.index
  },
  tokenizer(src) {
    const found = blockMath(src)
    if (found) return {type: 'chatMathBlock', ...found}
  },
  renderer: token => place(token.tex, true) + '\n',
}]

const attribute = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

const md = new Marked({breaks: true, gfm: true, extensions, tokenizer: {
  // Agents write ranges with one tilde (1~3, 2~3초); only ~~ strikes out.
  del(src) { return src.startsWith('~~') ? false : undefined },
}, renderer: {
  link({href, tokens}) {
    const file = linkedFile(href)
    return file ? `<a data-file="${attribute(file.name)}"${file.line ? ` data-line="${file.line}"` : ''}>${this.parser.parseInline(tokens)}</a>` : false
  },
}})

const FENCE = /^\s*(`{3,}|~{3,})/

function inRow(line: string) {
  let out = '', done = 0
  // Code spans are passed over whole, an escaped dollar is not math.
  for (const at of line.matchAll(/(`+)[^`]*?\1|\\\$|\$|\\\(/g)) {
    if (at.index < done || at[0].length > 1 && at[0] !== '\\(') continue
    const found = inlineMath(line.slice(at.index))
    if (!found) continue
    out += line.slice(done, at.index) + found.raw.replace(/\\?\|/g, '\\vert{}')
    done = at.index + found.raw.length
  }
  return out + line.slice(done)
}

/** A table splits its rows at every `|` (`\|` too, then unescaped) before math is found:
 *  inside math in a row they become `\vert`. */
function tableMath(src: string) {
  if (!src.includes('|')) return src
  let fence = ''
  return src.split('\n').map(line => {
    const mark = FENCE.exec(line)?.[1]
    if (mark && (!fence || mark[0] === fence[0] && mark.length >= fence.length)) {
      fence = fence ? '' : mark
      return line
    }
    return fence || !/^\s*\|/.test(line) ? line : inRow(line)
  }).join('\n')
}

/** The message's HTML, sanitized, with a placeholder for each piece of math. */
export function conversationMarkdown(text: string) {
  pieces = []
  const html = finishHtml(md.parse(tableMath(text)) as string)
  const math = pieces
  pieces = []
  return {html, math}
}

/** Each placeholder replaced by KaTeX's markup for its piece. */
export function putMath(root: DocumentFragment, math: MathPiece[]) {
  for (const node of root.querySelectorAll('[data-math]')) {
    const piece = math[Number(node.getAttribute('data-math'))]
    const made = document.createElement('template')
    if (piece) made.innerHTML = katex.renderToString(piece.tex, {displayMode: piece.display, throwOnError: false, strict: 'ignore', errorColor: 'var(--lint-error)'})
    node.replaceWith(made.content)
  }
}
