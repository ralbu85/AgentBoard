import { useEffect, useState } from 'react'
import type { PDFPageProxy } from 'pdfjs-dist'
import { annotationsOf, boxOn, type Annotation, type View } from './pdfNav'
import type { Rect } from './pdfText'

// What a PDF carries in itself: the comments someone (a reviewer, a reference
// manager, an agent) wrote into the file, on highlights, sticky notes and
// shapes. pdf.js draws their marks with the page; what they say is read here.
// They are the file's, so they are shown and never changed (a memo is the
// reader's own, kept beside the file: `pdfMemos`).

export interface PdfNote {
  id: string
  page: number
  /** Where it is on its page: the lines or shape it marks, and its sticky-note icons. */
  marks: Rect[]; icons: Rect[]
  text: string
  /** Who wrote it, as the file says (a tool often puts a label here). */
  author: string
}

// A link goes somewhere, a form field is filled in, a popup repeats its note,
// and free text is already written on the page.
const NOT_NOTES = new Set(['Link', 'Widget', 'Popup', 'FreeText'])

const wordsOf = (a: Annotation) => (a.contentsObj?.str || a.richText?.str || '').trim()

/** The boxes an annotation covers: each marked line (four corners apiece), or its rectangle. */
function boxesOf(a: Annotation, view: View): Rect[] {
  const boxes: Rect[] = [], q = a.quadPoints
  if (q && q.length >= 8) for (let i = 0; i + 8 <= q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]], ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]]
    boxes.push(boxOn(view, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]))
  }
  if (!boxes.length && Array.isArray(a.rect) && a.rect.length === 4) boxes.push(boxOn(view, a.rect))
  return boxes.filter(r => r.every(Number.isFinite) && r[2] > 0 && r[3] > 0)
}

/** A page's notes, top to bottom. A highlight and the sticky note beside it
 *  that say the same thing are one note, and a reply goes under what it answers. */
export function notesIn(annotations: Annotation[], view: View, page: number): PdfNote[] {
  const notes: PdfNote[] = [], said = new Map<string, PdfNote>(), byId = new Map<string, PdfNote>()
  const replies: {a: Annotation; text: string}[] = []
  const add = (a: Annotation, text: string) => {
    const boxes = boxesOf(a, view)
    if (!boxes.length) return
    const author = (a.titleObj?.str || '').trim(), key = author + '\n' + text
    let note = said.get(key)
    if (!note) {
      note = {id: `${page}:${a.id ?? notes.length}`, page, marks: [], icons: [], text, author}
      notes.push(note); said.set(key, note)
    }
    (a.subtype === 'Text' ? note.icons : note.marks).push(...boxes)
    if (a.id) byId.set(a.id, note)
  }
  for (const a of annotations) {
    if (!a || NOT_NOTES.has(a.subtype || '')) continue
    const text = wordsOf(a)
    if (!text) continue
    if (a.inReplyTo && a.replyType !== 'Group') replies.push({a, text}); else add(a, text)
  }
  for (const {a, text} of replies) {
    const note = byId.get(a.inReplyTo!)
    if (!note) { add(a, text); continue }
    const author = (a.titleObj?.str || '').trim()
    note.text += `\n\n${author ? author + ': ' : ''}${text}`
    if (a.id) byId.set(a.id, note)
  }
  return notes.sort((a, b) => topOf(a) - topOf(b))
}

/** Every box of a note, the marked lines first. */
export const rectsOf = (note: PdfNote) => [...note.marks, ...note.icons]
const topOf = (note: PdfNote) => rectsOf(note)[0]?.[1] ?? 0

const NONE: PdfNote[] = []
/** The notes of a whole PDF, page after page, once every page was asked. */
export function usePdfNotes(pages: PDFPageProxy[]) {
  const [found, setFound] = useState<{pages: PDFPageProxy[]; notes: PdfNote[]}>({pages: [], notes: NONE})
  useEffect(() => {
    if (!pages.length) return
    let cancelled = false
    void (async () => {
      const notes: PdfNote[] = []
      for (const page of pages) {
        const list = await annotationsOf(page)
        if (cancelled) return
        if (list.length) notes.push(...notesIn(list, page.getViewport({scale: 1}), page.pageNumber))
      }
      setFound({pages, notes: notes.length ? notes : NONE})
    })().catch(() => {})
    return () => { cancelled = true }
  }, [pages])
  return found.pages === pages ? found.notes : NONE
}
