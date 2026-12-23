import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {api} from '../api'
import {FilePanel} from './FilePanel'
import {openFolder} from './Viewer/openFile'

const disk: Record<string, string[]> = {'/w': ['papers/', 'a.md'], '/w/papers': ['a/', 'b/'], '/w/papers/a': ['main.tex'], '/w/papers/b': []}
let root: Root, host: HTMLDivElement, seen: string[]
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); seen = []
  vi.spyOn(api, 'files').mockImplementation(async (path: string) => ({path, entries: (disk[path] || []).map(name => ({name: name.replace('/', ''), type: name.endsWith('/') ? 'dir' : 'file', size: 1}))}))
  HTMLElement.prototype.scrollIntoView = function () { seen.push(this.getAttribute('data-dir') || '') }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); delete (HTMLElement.prototype as {scrollIntoView?: unknown}).scrollIntoView })
const settle = () => act(async () => { for (let k = 0; k < 6; k++) await new Promise(done => setTimeout(done, 0)) })
const rows = () => [...host.querySelectorAll('.tree-row')].map(row => row.querySelector('.tree-name')!.textContent + (row.classList.contains('shown') ? ' ←' : ''))

it('shows a folder a conversation named: opened down to it, its row in view', async () => {
  await act(async () => root.render(createElement(FilePanel, {initialPath: '/w', onClose: () => {}})))
  await settle()
  expect(rows()).toEqual(['papers', 'a.md'])
  act(() => openFolder('/w/papers/a'))
  await settle()
  expect(rows()).toEqual(['papers', 'a ←', 'main.tex', 'b', 'a.md'])
  expect(seen).toEqual(['/w/papers/a'])
  // One made since the tree was read, with every level above it open already.
  disk['/w/papers'].push('new/')
  act(() => openFolder('/w/papers/new'))
  await settle()
  disk['/w/papers'].pop()
  expect(seen).toEqual(['/w/papers/a', '/w/papers/new'])
})

it('shows it also in an explorer that was closed when it was asked for', async () => {
  openFolder('/w/papers/b')
  await act(async () => root.render(createElement(FilePanel, {initialPath: '/w', onClose: () => {}})))
  await settle()
  expect([rows(), seen]).toEqual([['papers', 'a', 'b ←', 'a.md'], ['/w/papers/b']])
  // Shown once: another explorer opened later stays as it was left.
  act(() => root.render(null))
  await act(async () => root.render(createElement(FilePanel, {initialPath: '/w', onClose: () => {}})))
  await settle()
  expect(seen).toHaveLength(1)
})
