import { expect, it } from 'vitest'
import { boxOn, destinationOf, linksIn, pageAt } from './pdfNav'

// A 600 × 800 point page at scale 1, not rotated: PDF y runs up, the view's down.
const view = { width: 600, height: 800, convertToViewportRectangle: ([x1, y1, x2, y2]: number[]) => [x1, 800 - y1, x2, 800 - y2] }

it('places a link by its rectangle and keeps only links that go somewhere', () => {
  expect(boxOn(view, [100, 700, 200, 720])).toEqual([100 / 600, 80 / 800, 100 / 600, 20 / 800])
  const rect = [10, 10, 50, 20]
  const links = linksIn([
    { subtype: 'Link', rect, url: 'https://arxiv.org/abs/1' },
    { subtype: 'Link', rect, dest: 'section.2' },
    { subtype: 'Link', rect, dest: [{ num: 4, gen: 0 }, { name: 'XYZ' }, 0, 700, null] },
    { subtype: 'Link', rect, action: 'NextPage' },
    { subtype: 'Link', rect, url: 'javascript:alert(1)' },   // not a web address: dropped
    { subtype: 'Link', rect, action: 'Print' },              // not a page action
    { subtype: 'Link', rect: [10, 10, 10, 20], dest: 'empty' }, // no width
    { subtype: 'Widget', rect, url: 'https://example.com' },
  ], view)
  expect(links.map(l => l.url ?? l.action ?? l.dest)).toEqual(['https://arxiv.org/abs/1', 'section.2', [{ num: 4, gen: 0 }, { name: 'XYZ' }, 0, 700, null], 'NextPage'])
})

it('reads a destination as a page and a point on it', async () => {
  const doc = {
    numPages: 10,
    getDestination: async (id: string) => id === 'cite.lecun' ? [{ num: 31, gen: 0 }, { name: 'XYZ' }, 72, 640, 0] : id === 'fit' ? [{ num: 7, gen: 0 }, { name: 'FitH' }, 500] : null,
    getPageIndex: async (ref: { num: number }) => ref.num === 31 ? 8 : ref.num === 7 ? 2 : 99,
  }
  expect(await destinationOf(doc, 'cite.lecun')).toEqual({ index: 8, x: 72, y: 640 })
  expect(await destinationOf(doc, 'fit')).toEqual({ index: 2, x: null, y: 500 })
  expect(await destinationOf(doc, [3, { name: 'Fit' }])).toEqual({ index: 3, x: null, y: null })   // a page index, not a reference
  expect(await destinationOf(doc, 'missing')).toBeNull()
  expect(await destinationOf(doc, [{ num: 1, gen: 0 }, { name: 'XYZ' }, 0, 0, 0])).toBeNull()      // a page past the end
})

it('takes the page whose top is above the view, and the last once the view is at the bottom', () => {
  const tops = [8, 820, 1632]   // three pages of 800 with 12 between them
  expect(pageAt(tops, 0, 600, 2452)).toBe(0)
  expect(pageAt(tops, 819, 600, 2452)).toBe(1)
  expect(pageAt(tops, 1200, 600, 2452)).toBe(1)
  // Short last pages (slides) never bring their top up: at the bottom, the last is current.
  expect(pageAt([8, 400, 792], 650, 600, 1250)).toBe(2)
  expect(pageAt([8, 400, 792], 600, 600, 1250)).toBe(1)
  expect(pageAt(tops, 0, 600, 500)).toBe(0)   // everything fits: the first
  expect(pageAt([], 0, 600, 0)).toBe(0)
})
