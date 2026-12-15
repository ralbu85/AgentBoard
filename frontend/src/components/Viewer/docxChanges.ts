import type {DocxEditStep, DocxParagraphText, DocxTextRange} from '@betteroffice/docx/yrs'
import type {Change} from './changeMarks'

/** A Word document's text for changeMarks, and its marks drawn back on the
 *  editor's pages (officeDocx). The text is the paragraphs as the engine reads
 *  them, a paragraph a line: the body's, then each table cell's (the engine
 *  reads cells as stories of their own and doesn't say where a table stands in
 *  the body). Headers, footers and notes aren't compared, nor fields: a
 *  comment's anchor reads as one, and a document rebuilt without the reader's
 *  comments would mark every paragraph that had one. Nothing here writes into
 *  the document but 되돌리기, an ordinary edit. */

export interface DocxPara {
  story: string
  paraId: string
  /** The paragraph as compared, its fields left out. */
  text: string
  /** Where each character of `text` is in the engine's paragraph, when fields were left out. */
  at?: number[]
  /** The engine's length of the paragraph. */
  size: number
}
export interface DocxText {
  /** The document version the paragraphs were read at; marks are drawn only on it. */
  version: string
  text: string
  paras: DocxPara[]
  /** Where each paragraph's line starts in `text`, and its end. */
  starts: number[]
}

/** Where one change shows on the pages: a paragraph that is new or rewritten, words in it that are new,
 *  or where paragraphs went; lengths and offsets are the engine's. */
export type DocxMark =
  | {kind: 'para'; story: string; paraId: string; length: number}
  | {kind: 'word'; story: string; paraId: string; start: number; end: number}
  | {kind: 'gone'; story: string; paraId: string; length: number; below: boolean}

/** A story of the body: the body itself or a cell of one of its tables. */
export const inBody = (story: string) => story === 'body' || story.startsWith('body:')

const OBJECT = '￼'   // a picture, field, break or note reference in the engine's text

type ReadParagraph = Pick<DocxParagraphText, 'paraId' | 'text'> & {atoms?: DocxParagraphText['atoms']}

function paragraph(story: string, p: ReadParagraph): DocxPara {
  const line = p.text.replace(/\n/g, ' ')
  const fields = new Set((p.atoms || []).filter(a => a.kind === 'field' && line[a.offset] === OBJECT).map(a => a.offset))
  if (!fields.size) return {story, paraId: p.paraId, text: line, size: line.length}
  const at: number[] = []
  let text = ''
  for (let i = 0; i < line.length; i++) if (!fields.has(i)) { text += line[i]; at.push(i) }
  return {story, paraId: p.paraId, text, at, size: line.length}
}

/** The text of the body's stories as read (`readStories`), body first, then the cells in table order. */
export function docxText(version: string, stories: {story: string; paragraphs: ReadParagraph[]}[]): DocxText {
  const order = stories.filter(s => inBody(s.story))
    .sort((a, b) => Number(b.story === 'body') - Number(a.story === 'body') || a.story.localeCompare(b.story, 'en', {numeric: true}))
  const paras: DocxPara[] = [], starts = [0]
  let text = ''
  for (const s of order) for (const p of s.paragraphs) {
    const para = paragraph(s.story, p)
    paras.push(para)
    text += para.text + '\n'
    starts.push(text.length)
  }
  return {version, text, paras, starts}
}

/** The engine's offset before `p.text[i]`, past any field left out there (the paragraph's end past the last). */
const before = (p: DocxPara, i: number) => i >= p.text.length ? p.size : p.at ? p.at[i] : i
/** The engine's offset after `p.text[i - 1]`, short of any field left out there (0 for the first). */
const after = (p: DocxPara, i: number) => i <= 0 ? 0 : p.at ? p.at[i - 1] + 1 : i

/** The paragraph whose line holds `offset` (paras.length past the last). */
export function lineAt(doc: DocxText, offset: number) {
  let lo = 0, hi = doc.paras.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (doc.starts[mid] <= offset) lo = mid; else hi = mid - 1
  }
  return lo
}

/** The range of a mark, as the editor's geometry takes it. */
export function markRange(mark: DocxMark): DocxTextRange {
  const [start, end] = mark.kind === 'para' ? [0, mark.length] : mark.kind === 'word' ? [mark.start, mark.end]
    : mark.below ? [mark.length, mark.length] : [0, 0]
  return {story: mark.story, start: {paraId: mark.paraId, offset: start}, end: {paraId: mark.paraId, offset: end}, view: 'accepted'}
}

/** A change's marks: its paragraphs, the new words in them, or (lines only removed) the place they went. */
export function marksOf(change: Change, doc: DocxText): DocxMark[] {
  const marks: DocxMark[] = []
  const first = lineAt(doc, change.from), last = lineAt(doc, change.to)
  for (let i = first; i < last && i < doc.paras.length; i++) {
    const p = doc.paras[i]
    marks.push({kind: 'para', story: p.story, paraId: p.paraId, length: p.size})
  }
  for (const w of change.words) {
    for (let i = lineAt(doc, w.from); i < doc.paras.length && doc.starts[i] < w.to; i++) {
      const p = doc.paras[i], start = Math.max(w.from - doc.starts[i], 0), end = Math.min(w.to - doc.starts[i], p.text.length)
      if (end > start) marks.push({kind: 'word', story: p.story, paraId: p.paraId, start: before(p, start), end: after(p, end)})
    }
  }
  if (change.to === change.from && doc.paras.length) {
    const p = doc.paras[Math.min(first, doc.paras.length - 1)]
    marks.push({kind: 'gone', story: p.story, paraId: p.paraId, length: p.size, below: first >= doc.paras.length})
  }
  return marks
}

/** The paragraph to bring into view for a change. */
export const changeParagraph = (marks: DocxMark[]) => marks[0] && {story: marks[0].story, paraId: marks[0].paraId}

/** Which change a place in the document belongs to (-1 for none). */
export function changeAtPlace(marks: DocxMark[][], story: string, paraId: string): number {
  return marks.findIndex(list => list.some(m => m.story === story && m.paraId === paraId && m.kind !== 'word'))
}

/** The edit that puts a change back as it was: the rewritten middle of each
 *  paragraph (its untouched ends keep their formatting), paragraphs added since
 *  removed, paragraphs removed since put back (they take the style beside them).
 *  A picture that went can't be put back from text, a middle holding a field
 *  (a comment's anchor) isn't rewritten over it, and a change running across
 *  the body and a table isn't put back. */
export function revertSteps(change: Change, doc: DocxText): {steps: DocxEditStep[]} | {error: string} {
  const first = lineAt(doc, change.from), last = lineAt(doc, change.to)
  const now = doc.paras.slice(first, last)
  const was = change.was ? change.was.replace(/\n$/, '').split('\n') : []
  if (new Set(now.map(p => p.story)).size > 1) return {error: '본문과 표에 걸친 곳이라 되돌릴 수 없습니다.'}
  const steps: DocxEditStep[] = []
  const shared = Math.min(now.length, was.length)
  for (let k = 0; k < shared; k++) {
    const a = now[k].text, b = was[k]
    if (a === b) continue
    let head = 0
    while (head < a.length && head < b.length && a[head] === b[head]) head++
    let tail = 0
    while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
    const text = b.slice(head, b.length - tail)
    if (text.includes(OBJECT)) return {error: '그림 같은 개체가 있던 곳이라 되돌릴 수 없습니다.'}
    const p = now[k], end = a.length - tail
    // The middle's characters only; fields beside it stay where they are.
    const [from, to] = head === end ? [after(p, head), after(p, head)] : [before(p, head), after(p, end)]
    if (to - from !== end - head) return {error: '메모나 필드가 걸린 곳이라 되돌릴 수 없습니다.'}
    const target = {kind: 'range' as const, story: p.story, start: {paraId: p.paraId, offset: from}, end: {paraId: p.paraId, offset: to}, view: 'accepted' as const}
    steps.push(!text ? {op: 'deleteText', target} : head === end ? {op: 'insertText', target, at: 'start', text} : {op: 'replaceText', target, text})
  }
  if (now.length > was.length) {
    const gone = now.slice(shared)
    steps.push({op: 'deleteParagraphs', story: gone[0].story, firstParaId: gone[0].paraId, lastParaId: gone[gone.length - 1].paraId})
  }
  if (was.length > now.length) {
    const back = was.slice(shared)
    if (back.some(line => line.includes(OBJECT))) return {error: '그림 같은 개체가 있던 곳이라 되돌릴 수 없습니다.'}
    const before = shared ? now[shared - 1] : first ? doc.paras[first - 1] : null, after = doc.paras[last]
    const anchor = before && (!after || before.story === (now[0] || after).story) ? {target: before, at: 'end' as const} : after ? {target: after, at: 'start' as const} : null
    if (!anchor) return {error: '되돌릴 자리를 찾지 못했습니다.'}
    steps.push({op: 'insertParagraphs', target: {story: anchor.target.story, paraId: anchor.target.paraId}, at: anchor.at, paragraphs: back.map(text => ({text}))})
  }
  return {steps}
}
