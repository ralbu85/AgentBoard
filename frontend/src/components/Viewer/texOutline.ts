/** A LaTeX source's outline, read from its own commands: sections (with their
 *  depth), the abstract, the appendix, the references, the files it reads, and
 *  figures and tables by their captions. Nothing is guessed: an entry is where
 *  its command is. What a comment, `\iffalse … \fi` or a comment/verbatim
 *  environment hides is left out, as TeX leaves it out. */

export type OutlineKind = 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection' | 'paragraph'
  | 'abstract' | 'appendix' | 'references' | 'input' | 'figure' | 'table'
export interface OutlineItem {
  kind: OutlineKind
  depth: number     // 0 for the top level the document uses
  title: string
  from: number      // where its command starts
  line: number      // from 1
  file?: string     // an \input or \include: the name it reads
}

const SECTIONS: OutlineKind[] = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph']
const RANK: Record<string, number> = {part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5}

/** The source with what TeX never reads blanked out, every offset kept. */
function readable(src: string) {
  const blank = (s: string) => s.replace(/[^\n]/g, ' ')
  return src
    .replace(/\\begin\{(comment|verbatim\*?|lstlisting|minted)\}[\s\S]*?\\end\{\1\}/g, blank)
    .replace(/\\iffalse\b[\s\S]*?\\fi\b/g, blank)
    .replace(/(^|[^\\])((?:\\\\)*)%.*/gm, (m, lead: string, slashes: string) => lead + slashes + blank(m.slice(lead.length + slashes.length)))
}

/** A {…} group starting at `i`: its inside and where it ends. */
function group(text: string, i: number): {inside: string; end: number} | null {
  if (text[i] !== '{') return null
  for (let depth = 0, k = i; k < text.length; k++) {
    if (text[k] === '\\') { k++; continue }
    if (text[k] === '{') depth++
    else if (text[k] === '}' && --depth === 0) return {inside: text.slice(i + 1, k), end: k + 1}
  }
  return null
}

/** A title as it reads: commands gone, their text kept, math without its dollars. */
export function plainTitle(tex: string) {
  // Innermost first: a footnote may hold a \cite.
  let s = tex
  for (let k = 0; k < 3; k++) s = s.replace(/\\(label|footnote|cite\w*|ref|eqref|autoref|cref|Cref|index)\*?\s*(\[[^\]]*\])?\{[^{}]*\}/g, '')
  s = s.replace(/\\texorpdfstring\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{([^{}]*)\}/g, '$2')
  for (let k = 0; k < 4; k++) s = s.replace(/\\[A-Za-z@]+\*?\s*(\[[^\]]*\])?\s*\{([^{}]*)\}/g, '$2')
  return s.replace(/\\\\|~/g, ' ').replace(/``/g, '“').replace(/''/g, '”')
    .replace(/(?<!\\)[{}$]/g, '').replace(/\\([%&#_${}])/g, '$1').replace(/\\[A-Za-z@]+\*?/g, '')
    .replace(/\s+/g, ' ').trim()
}

const HEADING_KIND: OutlineKind[] = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph']
/** A Markdown or Quarto document's headings (# … and underlined ones), outside
 *  front matter and code; the top level the document uses is depth 0. */
export function markdownOutline(src: string): OutlineItem[] {
  const items: (OutlineItem & {level: number})[] = []
  const lines = src.split('\n')
  let from = 0, fence = '', front = /^---\s*$/.test(lines[0] || '')
  lines.forEach((text, k) => {
    const at = from
    from += text.length + 1
    if (front) { if (k > 0 && /^(---|\.\.\.)\s*$/.test(text)) front = false; return }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1]
    if (fence) { if (open && open[0] === fence[0] && open.length >= fence.length && !/\S/.test(text.trim().slice(open.length))) fence = ''; return }
    if (open) { fence = open; return }
    const atx = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(text)
    const under = !atx && k > 0 && /^ {0,3}(=+|-+)[ \t]*$/.exec(text) && /\S/.test(lines[k - 1]) && !/^ {0,3}([-*+>#]|\d+[.)])/.test(lines[k - 1]) && items[items.length - 1]?.line !== k
      ? (text.trim()[0] === '=' ? 1 : 2) : 0
    const level = atx ? atx[1].length : under
    if (!level) return
    const raw = atx ? atx[2] : lines[k - 1]
    const title = raw.replace(/\s*\{[^}]*\}\s*$/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '').replace(/\$([^$]*)\$/g, '$1').trim()
    items.push({kind: HEADING_KIND[Math.min(level, 6) - 1] , depth: 0, level, title: title || '(제목 없음)', from: atx ? at : at - lines[k - 1].length - 1, line: atx ? k + 1 : k})
  })
  const top = Math.min(...items.map(i => i.level))
  return items.map(({level, ...item}) => ({...item, depth: level - top}))
}

export function texOutline(src: string): OutlineItem[] {
  const text = readable(src)
  const items: OutlineItem[] = []
  const lineStarts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1)
  const lineOf = (at: number) => {
    let lo = 0, hi = lineStarts.length - 1
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= at) lo = mid; else hi = mid - 1 }
    return lo + 1
  }
  const add = (kind: OutlineKind, title: string, from: number, file?: string) =>
    items.push({kind, depth: 0, title, from, line: lineOf(from), ...(file ? {file} : {})})
  const pattern = /\\(part|chapter|section|subsection|subsubsection|paragraph)\b\*?\s*(\[[^\]]*\])?\s*(?=\{)|\\begin\{(abstract|figure\*?|table\*?|sidewaysfigure|sidewaystable)\}|\\(appendix|printbibliography|bibliography|input|include|subfile)\b|\\begin\{thebibliography\}/g
  // A main file's preamble only defines things (a macro may hold a \section{#1}).
  const body = Math.max(0, text.search(/\\begin\{document\}/))
  pattern.lastIndex = body
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    const at = m.index
    if (m[1]) {
      const title = group(text, at + m[0].length)
      if (title && !title.inside.includes('#')) add(m[1] as OutlineKind, plainTitle(title.inside) || '(제목 없음)', at)
    } else if (m[3]) {
      const env = m[3].replace(/\*$/, '')
      if (env === 'abstract') { add('abstract', 'Abstract', at); continue }
      // A float is named by its caption (the short one if given), found before its \end.
      const end = text.indexOf(`\\end{${m[3]}}`, at)
      const body = text.slice(at, end < 0 ? at + 4000 : end)
      const cap = /\\caption\*?\s*(?:\[([^\]]*)\])?\s*(?=\{)/.exec(body)
      const caption = cap ? (cap[1] ?? group(body, cap.index + cap[0].length)?.inside ?? '') : ''
      add(env.endsWith('figure') ? 'figure' : 'table', plainTitle(caption) || '(캡션 없음)', at)
    } else if (m[4] === 'appendix') add('appendix', 'Appendix', at)
    else if (m[4] === 'input' || m[4] === 'include' || m[4] === 'subfile') {
      const name = /^\s*\{([^{}\n]+)\}/.exec(text.slice(at + m[0].length))?.[1].trim()
      if (name) add('input', name, at, name)
    } else if (m[4] === 'bibliography' || m[4] === 'printbibliography' || m[0].startsWith('\\begin{thebibliography')) {
      if (!items.some(i => i.kind === 'references')) add('references', 'References', at)
    }
  }
  // Depths: the top section level the document uses is 0; the rest sit under the section they follow.
  const top = Math.min(...items.filter(i => SECTIONS.includes(i.kind)).map(i => RANK[i.kind]), RANK.section)
  let current = 0
  for (const item of items) {
    if (SECTIONS.includes(item.kind)) current = item.depth = Math.max(0, RANK[item.kind] - top)
    else item.depth = item.kind === 'figure' || item.kind === 'table' || item.kind === 'input' ? current + 1 : 0
  }
  return items
}
