import {expect, it} from 'vitest'
import {Text} from '@codemirror/state'
import {lintKind, place} from './lint'

it('places ruff\'s rows and character columns in the editor\'s text', () => {
  const doc = Text.of(['x = "한글 😀 y"', 'print(z)'])
  // ruff counts characters; the editor counts UTF-16 units (the emoji is two).
  expect(doc.sliceString(place(doc, 1, 11), place(doc, 1, 12))).toBe('y')
  expect(place(doc, 2, 1)).toBe(doc.line(2).from)
  // An edit's end at the start of a line past the last is the end of the text.
  expect(place(doc, 3, 1)).toBe(doc.length)
  expect(place(doc, 1, 99)).toBe(doc.line(1).to)
})

it('lints each kind of source its own way', () => {
  expect(lintKind('table3.py')).toBe('python')
  expect(lintKind('results.tex')).toBe('tex')
  expect(lintKind('config.json')).toBe('json')
  expect(['app.tsx', 'server.mjs', 'style.css', 'ci.yml', 'page.html'].map(lintKind)).toEqual(Array(5).fill('syntax'))
  expect(lintKind('refs.bib')).toBeUndefined()
  expect(lintKind('notes.md')).toBeUndefined()
  expect(lintKind('data.csv')).toBeUndefined()
})

it('indents as the file already does', async () => {
  const {detectIndent} = await import('./CodeEditor')
  expect(detectIndent('def f():\n    if x:\n        return 1\n', 'python')).toBe('    ')
  expect(detectIndent('a:\n  b:\n    c: 1\n', 'yaml')).toBe('  ')
  expect(detectIndent('func f() {\n\treturn\n}\n', 'go')).toBe('\t')
  expect(detectIndent('', 'python')).toBe('    ')
  expect(detectIndent('', 'javascript')).toBe('  ')
})
