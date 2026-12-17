import { expect, it } from 'vitest'
import { notesIn, rectsOf } from './pdfNotes'

// A 600 × 800 point page at scale 1, not rotated: PDF y runs up, the view's down.
const view = { width: 600, height: 800, convertToViewportRectangle: ([x1, y1, x2, y2]: number[]) => [x1, 800 - y1, x2, 800 - y2] }
const said = (str: string) => ({ str })

it('reads a highlight and the sticky note beside it as one note, on the lines it marks', () => {
  // As PyMuPDF writes a comment: a highlight over two lines, an icon in the margin, and the icon's popup.
  const text = '[핵심 비교 대상] 정오보고 직접 회귀', who = said('Paper E [2.1 / 5.6]')
  const notes = notesIn([
    { id: '9R', subtype: 'Link', rect: [10, 10, 50, 20], url: 'https://doi.org/x' },
    { id: '1128R', subtype: 'Highlight', rect: [196, 401, 508, 425], contentsObj: said(text), titleObj: who,
      quadPoints: Float32Array.from([352, 424, 505, 424, 352, 411, 505, 411, 199, 414, 288, 414, 199, 401, 288, 401]) },
    { id: '1130R', subtype: 'Text', rect: [517, 405, 535, 423], contentsObj: said(text), titleObj: who },
    { id: '1131R', subtype: 'Popup', rect: [32, 631, 232, 731], contentsObj: said(text), titleObj: who },
  ], view, 2)
  expect(notes).toHaveLength(1)
  expect(notes[0]).toMatchObject({ id: '2:1128R', page: 2, text, author: 'Paper E [2.1 / 5.6]' })
  expect(notes[0].marks).toEqual([[352 / 600, 376 / 800, 153 / 600, 13 / 800], [199 / 600, 386 / 800, 89 / 600, 13 / 800]])
  expect(notes[0].icons).toEqual([[517 / 600, 377 / 800, 18 / 600, 18 / 800]])
  expect(rectsOf(notes[0])).toHaveLength(3)
})

it('lists a page top to bottom, puts a reply under its note and leaves out what says nothing', () => {
  const notes = notesIn([
    { id: '3R', subtype: 'Text', rect: [500, 100, 518, 118], contentsObj: said('아래쪽 메모'), titleObj: said('ralbu') },
    { id: '4R', subtype: 'Highlight', rect: [100, 700, 300, 712], contentsObj: said('') },            // a bare highlight
    { id: '5R', subtype: 'Square', rect: [100, 500, 300, 600], richText: said('그림이 흐립니다') },   // its words only as rich text
    { id: '6R', subtype: 'Text', rect: [500, 100, 518, 118], contentsObj: said('고쳤습니다'), titleObj: said('agent'), inReplyTo: '3R', replyType: 'R' },
    { id: '7R', subtype: 'FreeText', rect: [100, 300, 300, 320], contentsObj: said('쪽에 적힌 글') }, // already on the page
    { id: '8R', subtype: 'Ink', rect: [0, 0, 0, 0], contentsObj: said('자리 없음') },                 // nowhere to show it
  ], view, 1)
  expect(notes.map(n => [n.text, n.author])).toEqual([['그림이 흐립니다', ''], ['아래쪽 메모\n\nagent: 고쳤습니다', 'ralbu']])
  expect(notes[0].marks).toEqual([[100 / 600, 200 / 800, 200 / 600, 100 / 800]])
  expect(notes[1].icons).toHaveLength(1)
})
