import type { PDFPageProxy } from 'pdfjs-dist'
import type { Rect } from './pdfText'

// Going places in a PDF: the links on a page (pdf.js reads them as Link
// annotations), the place a link names in the document (a table of contents
// entry, a \ref, a \cite), and which page the reader is on.

/** A link's box on its page, as fractions of the page, and where it goes:
 *  a web address, a place in the document, or a page action (next, last …). */
export interface PdfLink { rect: Rect; url?: string; dest?: unknown; action?: string }

/** An annotation as pdf.js hands it over: a link, or something written or drawn on the page (`pdfNotes`). */
export interface Annotation {
  id?: string; subtype?: string; rect?: number[]; url?: string; dest?: unknown; action?: unknown
  quadPoints?: ArrayLike<number> | null; contentsObj?: {str?: string}; titleObj?: {str?: string}; richText?: {str?: string} | null
  inReplyTo?: string | null; replyType?: string
}
export interface View { width: number; height: number; convertToViewportRectangle(rect: number[]): number[] }

const WEB = /^https?:\/\//i
const ACTIONS = new Set(['NextPage', 'PrevPage', 'FirstPage', 'LastPage'])

/** A rectangle in the page's PDF points, as fractions of the page as shown (rotation included). */
export function boxOn(view: View, rect: number[]): Rect {
  const [x1, y1, x2, y2] = view.convertToViewportRectangle(rect)
  return [Math.min(x1, x2) / view.width, Math.min(y1, y2) / view.height, Math.abs(x2 - x1) / view.width, Math.abs(y2 - y1) / view.height]
}

/** The links among a page's annotations that lead somewhere this viewer can go. */
export function linksIn(annotations: Annotation[], view: View): PdfLink[] {
  const links: PdfLink[] = []
  for (const a of annotations) {
    if (a?.subtype !== 'Link' || !Array.isArray(a.rect) || a.rect.length !== 4) continue
    const url = typeof a.url === 'string' && WEB.test(a.url) ? a.url : undefined
    const dest = url ? undefined : a.dest ?? undefined
    const action = !url && dest === undefined && typeof a.action === 'string' && ACTIONS.has(a.action) ? a.action : undefined
    if (!url && dest === undefined && !action) continue
    const rect = boxOn(view, a.rect)
    if (rect[2] > 0 && rect[3] > 0) links.push({rect, url, dest, action})
  }
  return links
}

// A page's annotations are read once, for its links and for what is written on it.
const read = new WeakMap<PDFPageProxy, Promise<Annotation[]>>()
export function annotationsOf(page: PDFPageProxy) {
  let list = read.get(page)
  if (!list) {
    list = page.getAnnotations({intent: 'display'}).then(found => found as Annotation[]).catch(() => [])
    read.set(page, list)
  }
  return list
}

const found = new WeakMap<PDFPageProxy, Promise<PdfLink[]>>()
export function linksOf(page: PDFPageProxy) {
  let links = found.get(page)
  if (!links) {
    links = annotationsOf(page).then(list => linksIn(list, page.getViewport({scale: 1})))
    found.set(page, links)
  }
  return links
}

interface Doc { numPages: number; getDestination(id: string): Promise<unknown[] | null>; getPageIndex(ref: {num: number; gen: number}): Promise<number> }
/** The page (0-based) a destination names and, where it says, the point on it,
 *  in the page's PDF points (null: the destination doesn't say). */
export async function destinationOf(doc: Doc, dest: unknown): Promise<{index: number; x: number | null; y: number | null} | null> {
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest).catch(() => null) : dest
  if (!Array.isArray(explicit) || !explicit.length) return null
  const [ref, kind, ...args] = explicit
  const index = Number.isInteger(ref) ? ref as number
    : ref && typeof ref === 'object' ? await doc.getPageIndex(ref as {num: number; gen: number}).catch(() => -1) : -1
  if (index < 0 || index >= doc.numPages) return null
  const n = (v: unknown) => typeof v === 'number' ? v : null
  switch ((kind as {name?: string} | undefined)?.name) {
    case 'XYZ': return {index, x: n(args[0]), y: n(args[1])}
    case 'FitH': case 'FitBH': return {index, x: null, y: n(args[0])}
    case 'FitV': case 'FitBV': return {index, x: n(args[0]), y: null}
    case 'FitR': return {index, x: n(args[0]), y: n(args[3])}
    default: return {index, x: null, y: null}
  }
}

/** The page in view (0-based): the last one whose top is above the view's top,
 *  or the last page once the view can't go further down (a short last page,
 *  a slide, never reaches the top). `tops` ascend. */
export function pageAt(tops: number[], scrollTop: number, clientHeight: number, scrollHeight: number) {
  if (!tops.length) return 0
  if (scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2) return tops.length - 1
  let lo = 0, hi = tops.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (tops[mid] <= scrollTop + 1) lo = mid; else hi = mid - 1
  }
  return lo
}
