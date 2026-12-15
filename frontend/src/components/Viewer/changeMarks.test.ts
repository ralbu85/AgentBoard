import {beforeEach, expect, it} from 'vitest'
import {changesBetween, changesNow, clearChanges, marksKey, noteOutside, noteRequest} from './changeMarks'
import {mergeOver} from './merge3'

const K = 'tab'
beforeEach(() => clearChanges(K))
// What each change covers now, and what it was.
const marks = (text: string) => changesNow(K, text).map(c => [text.slice(c.from, c.to), c.was])

it('marks the lines a version from disk changed, with what they were', () => {
  const changes = changesBetween('a\nb\nc\nd\n', 'a\nB\nc\nnew\nd\n')!
  expect(changes.map(c => ['a\nB\nc\nnew\nd\n'.slice(c.from, c.to), c.was])).toEqual([['B\n', 'b\n'], ['new\n', '']])
  // Lines only removed: an empty range where they were.
  const gone = changesBetween('a\nb\nc\n', 'a\nc\n')!
  expect(gone).toMatchObject([{from: 2, to: 2, was: 'b\n'}])
})

it('marks the words a rewritten line changed, on both sides', () => {
  const was = '연구의 목적은 효율을 높이는 것이다.\n', now = '본 연구의 목적은 정확도를 높이는 것이다.\n'
  const [change] = changesBetween(was, now)!
  expect(change.words.map(w => now.slice(w.from, w.to))).toEqual(['본 ', '정확도를'])
  expect(change.removed.map(w => was.slice(w.from, w.to))).toEqual(['효율을'])
})

it('keeps the marks of several writes until 확인, and forgets them after', () => {
  noteOutside(K, 'a\nb\nc\n', 'a\nB\nc\n')
  noteOutside(K, 'a\nB\nc\n', 'a\nB\nc\nd\n')
  expect(marks('a\nB\nc\nd\n')).toEqual([['B\n', 'b\n'], ['d\n', '']])
  // A write that undoes an earlier one leaves no mark there.
  noteOutside(K, 'a\nB\nc\nd\n', 'a\nb\nc\nd\n')
  expect(marks('a\nb\nc\nd\n')).toEqual([['d\n', '']])
  clearChanges(K)
  expect(marks('a\nb\nc\nd\n')).toEqual([])
})

it('starts again with the first write after a request to an agent in the tab\'s workspace', () => {
  const here = '["local","/w"]', tab = marksKey(here, 'doc')
  const now = (text: string) => changesNow(tab, text).map(c => [text.slice(c.from, c.to), c.was])
  noteOutside(tab, 'a\nb\nc\n', 'a\nB\nc\n')
  noteRequest(here)
  // Marks stay until the agent writes again; then only what that answer changed.
  expect(now('a\nB\nc\n')).toEqual([['B\n', 'b\n']])
  noteOutside(tab, 'a\nB\nc\n', 'a\nB\nC\n')
  noteOutside(tab, 'a\nB\nC\n', 'a\nB\nC\nd\n')
  expect(now('a\nB\nC\nd\n')).toEqual([['C\nd\n', 'c\n']])
  // A request elsewhere doesn't.
  noteRequest('["local","/other"]')
  noteOutside(tab, 'a\nB\nC\nd\n', 'A\nB\nC\nd\n')
  expect(now('A\nB\nC\nd\n')).toEqual([['A\n', 'a\n'], ['C\nd\n', 'c\n']])
  clearChanges(tab)
})

it('leaves the reader\'s own edits unmarked, and takes a change they edited as checked', () => {
  noteOutside(K, 'a\nb\nc\nd\n', 'a\nB\nc\nD\n')
  // Typing elsewhere moves the marks with the text.
  expect(marks('top\na\nB\nc\nD\n')).toEqual([['B\n', 'b\n'], ['D\n', 'd\n']])
  // Editing the line an agent wrote: that one is checked, the other stays.
  expect(marks('a\nBee\nc\nD\n')).toEqual([['D\n', 'd\n']])
  // The next write starts from what the reader has now; a line added under a changed one joins it.
  noteOutside(K, 'top\na\nBee\nc\nD\n', 'top\nA\nBee\nc\nD\ne\n')
  expect(marks('top\nA\nBee\nc\nD\ne\n')).toEqual([['A\n', 'a\n'], ['D\ne\n', 'd\n']])
})

it('puts the changes of one side into the other, the first winning where both changed', () => {
  const base = 'a\nb\nc\nd\n'
  expect(mergeOver(base, 'a\nb\nc\nd\ne\n', 'A\nb\nc\nd\n')).toBe('A\nb\nc\nd\ne\n')
  expect(mergeOver(base, 'a\nmine\nc\nd\n', 'a\ntheirs\nc\nD\n')).toBe('a\nmine\nc\nD\n')
  // Added right next to the other side's change: both kept.
  expect(mergeOver(base, 'a\nb\nnew\nc\nd\n', 'a\nB\nc\nd\n')).toBe('a\nB\nnew\nc\nd\n')
  // Changes chained across both sides: the first side's version of the whole stretch.
  expect(mergeOver(base, 'A\nB\nc\nd\n', 'a\nX\nY\nd\n')).toBe('A\nB\nc\nd\n')
})
