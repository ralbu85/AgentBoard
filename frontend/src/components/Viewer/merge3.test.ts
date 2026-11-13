import {expect, it} from 'vitest'
import {merge3} from './merge3'

const lines = (n: number, tag = 'L') => Array.from({length: n}, (_, k) => `${tag}${k}\n`)

it('keeps both sides when they changed different lines', () => {
  const base = 'a\nb\nc\nd\ne\n'
  expect(merge3(base, 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n')).toBe('A\nb\nc\nd\nE\n')
  // A replaced line right next to the other side's replaced line is still separate.
  expect(merge3(base, 'a\nB\nc\nd\ne\n', 'a\nb\nC\nd\ne\n')).toBe('a\nB\nC\nd\ne\n')
  // Lines added or removed on one side move the other side's change with them.
  expect(merge3(base, 'a\nb\nc\nd\nE\n', 'x\ny\na\nc\nd\ne\n')).toBe('x\ny\na\nc\nd\nE\n')
  expect(merge3(base, 'a\nb\nc\nd\ne\nf\n', 'A\nb\nc\nd\ne\n')).toBe('A\nb\nc\nd\ne\nf\n')
})

it('is a conflict when both changed the same lines, or added at the same place', () => {
  const base = 'a\nb\nc\n'
  expect(merge3(base, 'a\nmine\nc\n', 'a\ntheirs\nc\n')).toBeNull()
  expect(merge3(base, 'a\nb\nmine\nc\n', 'a\nb\ntheirs\nc\n')).toBeNull()
  // Added next to a line the other side replaced: which comes first isn't known.
  expect(merge3(base, 'a\nB\nc\n', 'a\nb\nnew\nc\n')).toBeNull()
  expect(merge3(base, 'a\nc\n', 'a\nB\nc\n')).toBeNull()
})

it('takes a change made on both sides once, and either side when the other kept the base', () => {
  expect(merge3('a\nb\n', 'a\nB\n', 'a\nB\n')).toBe('a\nB\n')
  expect(merge3('a\nb\nc\n', 'A\nb\nC\n', 'A\nb\nc\n')).toBe('A\nb\nC\n')
  expect(merge3('a\n', 'a\n', 'z\n')).toBe('z\n')
  expect(merge3('a\n', 'z\n', 'a\n')).toBe('z\n')
  expect(merge3('', 'mine', '')).toBe('mine')
})

it('treats a last line without a newline as its own line', () => {
  expect(merge3('a\nb', 'A\nb', 'a\nb\n')).toBe('A\nb\n')
  expect(merge3('a\nb', 'a\nB', 'a\nb\n')).toBeNull()
})

it('merges scattered edits in a long file the way they were made', () => {
  let seed = 7
  const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  for (let run = 0; run < 200; run++) {
    const base = lines(60)
    // Each side edits its own half; the halves are kept apart by untouched lines.
    const edit = (from: number, to: number, tag: string) => {
      const out = base.slice()
      for (let k = to - 1; k >= from; k--) {
        const r = rand(6)
        if (r === 0) out.splice(k, 1)
        else if (r === 1) out.splice(k, 1, `${tag}${k}\n`)
        else if (r === 2) out.splice(k + 1, 0, `${tag}+${k}\n`)
      }
      return out
    }
    const mine = edit(1, 28, 'm'), theirs = edit(31, 59, 't')
    // Mine's version up to line 28, then theirs' from there (neither touched lines 28–30).
    const mineHead = mine.slice(0, mine.indexOf('L28\n')), theirsTail = theirs.slice(theirs.indexOf('L28\n'))
    expect(merge3(base.join(''), mine.join(''), theirs.join(''))).toBe(mineHead.concat(theirsTail).join(''))
    expect(merge3(base.join(''), theirs.join(''), mine.join(''))).toBe(mineHead.concat(theirsTail).join(''))
  }
})

it('gives up on diffs too large to compare rather than guessing', () => {
  const base = lines(3000), mine = base.slice(), theirs = lines(3000, 'T')
  mine[0] = 'first\n'
  expect(merge3(base.join(''), mine.join(''), theirs.join(''))).toBeNull()
})
