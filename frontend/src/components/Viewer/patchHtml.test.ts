import {expect, it} from 'vitest'
import {patchHtml} from './patchHtml'

const show = (root: HTMLElement, ...blocks: string[]) => patchHtml(root, blocks.map((b, k) => b.replace('>', ` data-mb="${k}">`)).join('\n'))
const numbers = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-mb]')].map(el => [el.dataset.mb, el.textContent])

it('replaces the changed block only: the rest keep their elements and what was added to them', () => {
  const root = document.createElement('div')
  show(root, '<p>one</p>', '<p><img src="a.png"></p>', '<p>three</p>')
  const [one, picture, three] = root.children
  one.classList.add('coloured')
  show(root, '<p>one</p>', '<p><img src="a.png"></p>', '<p>three, rewritten</p>')
  expect(root.children[0]).toBe(one)
  expect(one.className).toBe('coloured')
  expect(root.children[1]).toBe(picture)
  expect(root.children[2]).not.toBe(three)
  expect(root.textContent).toBe('one\n\nthree, rewritten')
})

it('gives the blocks that stay their new numbers when one comes or goes above them', () => {
  const root = document.createElement('div')
  show(root, '<p>one</p>', '<p>two</p>', '<p>three</p>')
  const three = root.children[2]
  show(root, '<p>zero</p>', '<p>one</p>', '<p>two</p>', '<p>three</p>')
  expect(numbers(root)).toEqual([['0', 'zero'], ['1', 'one'], ['2', 'two'], ['3', 'three']])
  show(root, '<p>two</p>', '<p>three</p>', '<p>last</p>')
  expect(numbers(root)).toEqual([['0', 'two'], ['1', 'three'], ['2', 'last']])
  expect(root.children[1]).toBe(three)
  show(root)
  expect(root.childNodes.length).toBe(0)
})

it('sees a number written in the text as text', () => {
  const root = document.createElement('div')
  patchHtml(root, '<pre data-mb="0">&lt;p data-mb="1"&gt;</pre>')
  patchHtml(root, '<pre data-mb="0">&lt;p data-mb="2"&gt;</pre>')
  expect(root.textContent).toBe('<p data-mb="2">')
})

it('draws the whole page when its pieces were moved by something else', () => {
  const root = document.createElement('div')
  show(root, '<p>one</p>', '<p>two</p>')
  root.children[0].remove()
  show(root, '<p>one</p>', '<p>two</p>', '<p>three</p>')
  expect(root.textContent).toBe('one\ntwo\nthree')
})
