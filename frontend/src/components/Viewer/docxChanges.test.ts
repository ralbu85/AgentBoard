// @vitest-environment node
import {describe, expect, it} from 'vitest'
import {createYrsSession, type YrsSession} from '@betteroffice/docx/yrs'
import {changesBetween} from './changeMarks'
import {changeAtPlace, docxText, marksOf, revertSteps, type DocxText} from './docxChanges'
import {docxFile} from '../../test/docxFile'

const para = (text: string, i: number) => ({paraId: `p${i}`, text})
const fake = (stories: Record<string, string[]>) => docxText('v1', Object.entries(stories).map(([story, lines]) => ({story, paragraphs: lines.map(para)})))

async function open(body: Parameters<typeof docxFile>[0]) {
  const session = await createYrsSession()
  session.openDocx(docxFile(body), true)
  return session
}
function textOf(session: YrsSession): DocxText {
  const res = session.readStories({stories: ['body', 'tableCell'], view: 'accepted'})
  if (!res.ok) throw new Error(res.failure.message)
  return docxText(res.version, res.stories.flatMap(s => s.ok ? [s] : []))
}

describe('docxChanges', () => {
  it('reads the body, then table cells in order, a paragraph a line; not headers', () => {
    const doc = fake({'body:t0:r0c10': ['k'], 'hf:rId7:t0:r0c0': ['header'], 'body:t0:r0c2': ['c'], body: ['a', 'b']})
    expect(doc.text).toBe('a\nb\nc\nk\n')
    expect(doc.paras.map(p => p.story)).toEqual(['body', 'body', 'body:t0:r0c2', 'body:t0:r0c10'])
    expect(doc.starts).toEqual([0, 2, 4, 6, 8])
  })

  it('marks a rewritten paragraph and its new words, a new one whole, and where one went', () => {
    const seen = fake({body: ['제목', '트랜스듀서의 효율을 높였다.', '그대로', '지울 문단', '끝']})
    const doc = fake({body: ['제목', '트랜스듀서의 정확도를 높였다.', '그대로', '끝', '새 문단']})
    const changes = changesBetween(seen.text, doc.text)!
    const marks = changes.map(c => marksOf(c, doc))
    expect(marks).toEqual([
      [{kind: 'para', story: 'body', paraId: 'p1', length: 16}, {kind: 'word', story: 'body', paraId: 'p1', start: 7, end: 11}],
      [{kind: 'gone', story: 'body', paraId: 'p3', length: 1, below: false}],
      [{kind: 'para', story: 'body', paraId: 'p4', length: 4}],
    ])
    expect(doc.paras[1].text.slice(7, 11)).toBe('정확도를')
    expect(changeAtPlace(marks, 'body', 'p4')).toBe(2)
    expect(changeAtPlace(marks, 'body', 'p0')).toBe(-1)
    // Paragraphs gone from the end are marked below the last one.
    const cut = fake({body: ['제목']})
    expect(marksOf(changesBetween('제목\n꼬리\n', cut.text)![0], cut)).toEqual([{kind: 'gone', story: 'body', paraId: 'p0', length: 2, below: true}])
  })

  it('refuses to put back a picture from text, or a change across the body and a table', () => {
    const doc = fake({body: ['그림 없음'], 'body:t0:r0c0': ['칸']})
    const [picture] = changesBetween('그림 ￼ 있음\n칸\n', doc.text)!
    expect(revertSteps(picture, doc)).toEqual({error: '그림 같은 개체가 있던 곳이라 되돌릴 수 없습니다.'})
    const [across] = changesBetween('다른 글\n다른 칸\n', doc.text)!
    expect(revertSteps(across, doc)).toEqual({error: '본문과 표에 걸친 곳이라 되돌릴 수 없습니다.'})
  })

  it('leaves fields (a comment\'s anchor reads as one) out of the text, and marks by the engine\'s offsets', () => {
    const doc = docxText('v1', [{story: 'body', paragraphs: [
      {paraId: 'p0', text: '첫 ￼문단.￼', atoms: [{kind: 'field', offset: 2}, {kind: 'field', offset: 6}]},
      {paraId: 'p1', text: '그림 ￼', atoms: [{kind: 'image', offset: 3}]},
    ]}])
    expect(doc.text).toBe('첫 문단.\n그림 ￼\n')
    const [change] = changesBetween('첫 단락.\n그림 ￼\n', doc.text)!
    expect(marksOf(change, doc)).toEqual([
      {kind: 'para', story: 'body', paraId: 'p0', length: 7},
      {kind: 'word', story: 'body', paraId: 'p0', start: 3, end: 5},
    ])
    // Putting the words back rewrites only them, beside the fields.
    expect(revertSteps(change, doc)).toEqual({steps: [{op: 'replaceText', text: '단락',
      target: {kind: 'range', story: 'body', start: {paraId: 'p0', offset: 3}, end: {paraId: 'p0', offset: 5}, view: 'accepted'}}]})
    // A field inside what would be rewritten isn't written over.
    const held = docxText('v1', [{story: 'body', paragraphs: [{paraId: 'p0', text: '가나￼다라', atoms: [{kind: 'field', offset: 2}]}]}])
    const [over] = changesBetween('가XY라\n', held.text)!
    expect(revertSteps(over, held)).toEqual({error: '메모나 필드가 걸린 곳이라 되돌릴 수 없습니다.'})
  })

  it('a comment the rebuilt document dropped is no change, and 되돌리기 keeps one', async () => {
    const commented = await open(['제목', {text: '자기변형 트랜스듀서의 효율을 높였다.', comment: '더 직접적으로'}])
    const rebuilt = await open(['제목', '자기변형 트랜스듀서의 효율을 높였다.'])
    const seen = textOf(rebuilt)
    expect(textOf(commented).text).toBe(seen.text)
    // The reader commented on an agent's rewrite; its words go back, the comment stays.
    const session = await open(['제목', {text: '자기변형 트랜스듀서의 정확도를 높였다.', comment: '왜 바꿨나'}])
    let doc = textOf(session)
    const [change] = changesBetween(seen.text, doc.text)!
    const plan = revertSteps(change, doc)
    if ('error' in plan) throw new Error(plan.error)
    expect(session.applyEdits({expectVersion: doc.version, steps: plan.steps}).ok).toBe(true)
    doc = textOf(session)
    expect(doc.text).toBe(seen.text)
    expect(doc.paras[1].size).toBe(doc.paras[1].text.length + 1)
  })

  it('되돌리기 puts each change back in the Word engine, words, cells and paragraphs', async () => {
    const before = await open(['제목', '자기변형 트랜스듀서의 효율을 높였다.', '둘째 문단.', '셋째 문단.', [['칸 하나', '칸 둘']], '끝.'])
    const seen = textOf(before)
    const session = await open(['제목', '자기변형 트랜스듀서의 정확도를 크게 높였다.', '둘째 문단.', [['칸 하나', '칸 셋']], '끝.', '새로 붙인 문단.'])
    let doc = textOf(session)
    const first = changesBetween(seen.text, doc.text)!
    expect(first).toHaveLength(4)
    const words = marksOf(first[0], doc).filter(m => m.kind === 'word')
    expect(words.map(m => m.kind === 'word' && doc.paras[1].text.slice(m.start, m.end))).toEqual(['정확도를 크게'])
    // One at a time, as the reader would, from the last.
    for (let left = first.length; left > 0; left--) {
      const changes = changesBetween(seen.text, doc.text)!
      expect(changes).toHaveLength(left)
      const plan = revertSteps(changes[left - 1], doc)
      if ('error' in plan) throw new Error(plan.error)
      const res = session.applyEdits({expectVersion: doc.version, steps: plan.steps})
      expect(res.ok).toBe(true)
      doc = textOf(session)
    }
    expect(doc.text).toBe(seen.text)
  })
})
