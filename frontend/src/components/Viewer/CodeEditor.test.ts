import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {expect, it} from 'vitest'
import {CodeEditor, memoLines} from './CodeEditor'

it('marks only the lines a memo has in the file as it is now', () => {
  // A passage picked in the rendered view has no lines; a file can shrink under a memo.
  expect(memoLines([{startLine: 0, endLine: 0}], 345)).toEqual([])
  expect(memoLines([{startLine: 3, endLine: 5}, {startLine: 4, endLine: 9}, {startLine: 1, endLine: 1}], 6)).toEqual([1, 3, 4, 5, 6])
  expect(memoLines([{startLine: 8, endLine: 9}], 6)).toEqual([])
})

it('draws a source whose memo has no lines', () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div'), root = createRoot(host)
  document.body.append(host)
  const memo = {startLine: 0, startCol: 0, endLine: 0, endCol: 0, text: '중복이 많다', selectedText: 'These onboard logs'}
  const editor = (memos: typeof memo[]) => createElement(CodeEditor, {content: '# Data\n\nThese onboard logs are matched.\n', lang: 'markdown', memos, onChange: () => {}, onSave: () => {}})
  act(() => root.render(editor([])))
  act(() => root.render(editor([memo, {...memo, startLine: 3, endLine: 3}])))
  expect(host.querySelectorAll('.cm-memo-line').length).toBe(1)
  expect(host.querySelector('.cm-memo-line')?.textContent).toBe('These onboard logs are matched.')
  act(() => root.unmount())
  host.remove()
})
