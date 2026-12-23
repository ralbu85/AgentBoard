import {Fragment} from 'react'

// What tells one file from the next, a version or a date, stands at the end of its
// name, and there an ordinary cut (…) falls. Where there is room a name is shown
// whole, on more lines (WholeName); on a single line its middle goes (CutName).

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

export function CutName({name}: {name: string}) {
  const [head, end, extension] = nameParts(name)
  return <span className={`cut-name${end ? ' split' : ''}`}><span>{head}</span><span className="cut-end">{end}</span><span className="cut-extension">{extension}</span></span>
}

/** The line may break after a _ - or . as well as where the browser would. */
export const WholeName = ({name}: {name: string}) =>
  <>{name.split(/([^_.-]*[_.-]+)/).filter(Boolean).map((part, i) => <Fragment key={i}>{part}<wbr/></Fragment>)}</>
