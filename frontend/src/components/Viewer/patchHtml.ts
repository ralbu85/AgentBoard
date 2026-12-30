import {diffItems} from './merge3'

/** Shows `html` in `root`, replacing only the pieces (top-level blocks) that
 *  changed. Set whole, every version of a document fetched its pictures again
 *  (the gateway sends `no-store`) and moved the page under the reader while
 *  they loaded. A piece that stays keeps its element, with what was added to it
 *  on screen (code colours, diagrams, an opened callout), and takes its new
 *  block numbers (`data-mb`), which shift when a block comes or goes above it. */

interface Piece { key: string; nodes: ChildNode[] }
const pages = new WeakMap<HTMLElement, Piece[]>()

const numbered = (nodes: ChildNode[]) => nodes.flatMap(node => node instanceof HTMLElement
  ? [...(node.hasAttribute('data-mb') ? [node] : []), ...node.querySelectorAll<HTMLElement>('[data-mb]')] : [])

function piecesOf(html: string): Piece[] {
  const template = document.createElement('template')
  template.innerHTML = html
  const pieces: Piece[] = []
  // An element with the text after it (a line break, as a rule).
  for (const node of [...template.content.childNodes]) {
    if (node instanceof Element || !pieces.length) pieces.push({key: '', nodes: [node]})
    else pieces[pieces.length - 1].nodes.push(node)
  }
  for (const piece of pieces) {
    // Which elements are blocks counts; which number each has doesn't, nor does
    // the line break after it (the last block may have none).
    const blocks = numbered(piece.nodes), numbers = blocks.map(el => el.dataset.mb!)
    for (const el of blocks) el.dataset.mb = ''
    piece.key = piece.nodes.map(node => node instanceof Element ? node.outerHTML : node.textContent).join('').trimEnd()
    blocks.forEach((el, k) => { el.dataset.mb = numbers[k] })
  }
  return pieces
}

export function patchHtml(root: HTMLElement, html: string) {
  const next = piecesOf(html), was = pages.get(root)
  const whole = !was || was.some(piece => piece.nodes.some(node => node.parentNode !== root))
  const hunks = whole ? null : diffItems(was.map(p => p.key), next.map(p => p.key))
  if (!was || !hunks) {
    root.replaceChildren(...next.flatMap(p => p.nodes))
    pages.set(root, next)
    return
  }
  const page: Piece[] = []
  let a = 0, b = 0
  const keepUntil = (end: number) => {
    for (; a < end; a++, b++) {
      const numbers = numbered(next[b].nodes)
      numbered(was[a].nodes).forEach((el, k) => { if (numbers[k]) el.dataset.mb = numbers[k].dataset.mb })
      page.push(was[a])
    }
  }
  for (const h of hunks) {
    keepUntil(h.a0)
    const before = was[h.a1]?.nodes[0] ?? null
    for (const piece of was.slice(h.a0, h.a1)) for (const node of piece.nodes) node.remove()
    for (const piece of next.slice(h.b0, h.b1)) { for (const node of piece.nodes) root.insertBefore(node, before); page.push(piece) }
    a = h.a1; b = h.b1
  }
  keepUntil(was.length)
  pages.set(root, page)
}
