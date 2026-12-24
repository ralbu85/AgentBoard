import {Fragment, useLayoutEffect, useRef} from 'react'

// What tells one file from the next, a version or a date, stands at the end of its
// name, and there an ordinary cut (…) falls. On a single line its middle goes
// instead (CutName); a list of files (FileName) shows names whole, on more lines,
// where the screen is large, and on one line where it isn't (`.cut-name.roomy`).

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new (Intl as unknown as {Segmenter: new (locale: string) => {segment(text: string): Iterable<{segment: string}>}}).Segmenter('ko') : null
/** Letters as read: a Korean name from a Mac spells one syllable with two or three characters. */
const letters = (text: string) => segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text)
const columns = (letter: string) => letter.codePointAt(0)! >= 0x1100 ? 2 : 1
const START = 6, END = 10   // columns: what is left of the beginning at least, and of the end at most

/** A name as its beginning, its end (without the extension) and its extension. */
export function nameParts(name: string): [string, string, string] {
  const dot = name.lastIndexOf('.'), split = dot > 0 && name.length - dot <= 8 ? dot : name.length
  const head = letters(name.slice(0, split)), end: string[] = []
  let left = head.reduce((sum, letter) => sum + columns(letter), 0), used = 0
  while (head.length) {
    const next = columns(head[head.length - 1])
    if (left - next < START || used + next > END) break
    end.unshift(head.pop()!); left -= next; used += next
  }
  return [head.join(''), end.join(''), name.slice(split)]
}

/** What a name that doesn't fit shows: its beginning and its end closed up around
 *  one …; nothing when it fits. Measured on the name as it is laid out. */
function shortened(element: HTMLElement): string {
  if (!element.clientWidth) return ''   // whole on the lines it takes, or out of sight
  const pieces: {node: Text; from: number}[] = [], walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let text = ''
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.parentElement!.getClientRects().length) { pieces.push({node, from: text.length}); text += node.data }   // a narrow tab leaves the extension out
  }
  if (!text) return ''
  const range = document.createRange(), room = element.getBoundingClientRect().width
  range.setStart(pieces[0].node, 0)
  const width = (to: number) => {
    if (!to) return 0
    const piece = pieces.filter(({from}) => from < to).pop()!
    range.setEnd(piece.node, to - piece.from)
    return range.getBoundingClientRect().width
  }
  const all = width(text.length)
  if (all <= room + .5) return ''
  const keep = room - parseFloat(getComputedStyle(element).fontSize)   // the … is a little narrower than a letter is high
  const stops = [0]
  for (const letter of letters(text)) stops.push(stops[stops.length - 1] + letter.length)
  let end = Math.max(0, stops.indexOf(nameParts(text)[0].length))
  while (end < stops.length - 1 && all - width(stops[end]) > keep * .6) end++
  const left = keep - (all - width(stops[end]))
  let low = 0, high = end
  while (low < high) { const middle = Math.ceil((low + high) / 2); if (width(stops[middle]) <= left) low = middle; else high = middle - 1 }
  return `${text.slice(0, stops[low]).trimEnd()}…${text.slice(stops[end]).trimStart()}`
}

// One observer for every name: it measures those that are new or whose room changed
// together, before they are painted, and only then writes.
const shown = new Set<HTMLElement>()
const fit = (elements: HTMLElement[]) => {
  for (const [element, text] of elements.map(element => [element, shortened(element)] as const)) {
    if (text) element.dataset.cut = text; else delete element.dataset.cut
  }
}
let sizes: ResizeObserver | null = null
function observer() {
  if (!sizes) {
    sizes = new ResizeObserver(entries => fit(entries.map(entry => entry.target as HTMLElement)))
    document.fonts?.addEventListener?.('loadingdone', () => fit([...shown]))   // a face that came late has other widths
  }
  return sizes
}

export function CutName({name, roomy}: {name: string; roomy?: boolean}) {
  const element = useRef<HTMLSpanElement>(null), [head, end, extension] = nameParts(name)
  useLayoutEffect(() => {
    const at = element.current!
    if (typeof ResizeObserver === 'undefined') return
    shown.add(at); observer().observe(at)
    return () => { shown.delete(at); observer().unobserve(at) }
  }, [name])
  return <span ref={element} className={`cut-name${roomy ? ' roomy' : ''}`}><span>{roomy ? <WholeName name={head + end} /> : head + end}</span><span className="cut-extension">{extension}</span></span>
}

/** A name in a list of files. The styles alone decide how it stands, so a window made larger shows it whole at once. */
export const FileName = ({name}: {name: string}) => <CutName name={name} roomy />

/** Whether a name inside is short of its middle right now. */
export const isCut = (element: HTMLElement) => !!element.querySelector('.cut-name[data-cut]')

/** The line may break after a _ - or . as well as where the browser would. */
export const WholeName = ({name}: {name: string}) =>
  <>{name.split(/([^_.-]*[_.-]+)/).filter(Boolean).map((part, i) => <Fragment key={i}>{part}<wbr/></Fragment>)}</>
