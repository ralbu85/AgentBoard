import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {useStore, type ViewerTab} from '../../store'
import {PhoneTabs, before} from './PhoneTabs'

const file = (id: string, dirty = false): ViewerTab => ({id, name: id, path: '/p/' + id, content: '', type: 'code', lang: '', dirty})
const talk = (id: string): ViewerTab => ({id: `terminal:${id}`, name: `세션 ${id}`, path: `terminal:${id}`, content: '', type: 'terminal', lang: '', sessionId: id})
const tabs = [file('a.py'), talk('1'), file('b.py'), talk('2')]
let root: Root, host: HTMLDivElement, key = 0
const onSelect = vi.fn(), onClose = vi.fn()
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); onSelect.mockReset(); onClose.mockReset(); key++
  vi.stubGlobal('ResizeObserver', class {observe() {} unobserve() {} disconnect() {}})
  useStore.setState({workspaceCwd: '/p', sessions: {}, progress: {}})
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const draw = (activeId: string, all = tabs) => act(() => root.render(createElement(PhoneTabs, {workspaceKey: `w${key}`, tabs: all, activeId, onSelect, onClose, actions: null})))
const press = (selector: string) => act(() => { document.querySelector<HTMLElement>(selector)!.click() })
const settle = () => act(() => { vi.advanceTimersByTime(400) })
const touch = (type: string, x: number) => act(() => {
  const event = new MouseEvent(type, {bubbles: true, clientX: x, clientY: 10})
  Object.defineProperty(event, 'pointerType', {value: 'touch'})
  host.querySelector('.phone-tab-name')!.dispatchEvent(event)
})

it('says which tab is open and goes back to the one before with one tap', () => {
  draw('terminal:1')
  expect(host.querySelector('.phone-tab-name .vtab-name')!.textContent).toBe('세션 1')
  expect(host.querySelector('.phone-tab-back')).toBeNull()
  draw('b.py'); press('.phone-tab-back')
  expect(onSelect).toHaveBeenLastCalledWith('terminal:1')
  draw('terminal:1'); press('.phone-tab-back')
  expect(onSelect).toHaveBeenLastCalledWith('b.py')
})

it('knows a file\'s way back to a conversation even when none was seen here yet', () => {
  expect(before(tabs, 'a.py', [])!.id).toBe('terminal:1')
  expect(before(tabs, 'terminal:1', [])).toBeUndefined()
  expect(before(tabs, 'a.py', ['a.py', 'closed.py', 'b.py'])!.id).toBe('b.py')
})

it('turns to the neighbours with a swipe over the name: sessions first, then files', () => {
  draw('terminal:2')
  const swipe = (to: number) => { touch('pointerdown', 200); touch('pointermove', to); touch('pointerup', to) }
  swipe(80); expect(onSelect).toHaveBeenLastCalledWith('a.py')
  swipe(320); expect(onSelect).toHaveBeenLastCalledWith('terminal:1')
  onSelect.mockReset(); swipe(194); expect(onSelect).not.toHaveBeenCalled()
  draw('terminal:1'); swipe(320); expect(onSelect).not.toHaveBeenCalled()   // nothing before the first
})

it('lists every tab without calling up the keyboard, and goes before the page draws the pick', () => {
  draw('terminal:1'); press('.phone-tab-name')
  expect(Array.from(document.querySelectorAll('.tab-sheet h3')).map(h => h.firstChild!.textContent)).toEqual(['세션 ', '파일 '])
  expect(Array.from(document.querySelectorAll<HTMLElement>('.tab-sheet-row')).map(r => r.dataset.row)).toEqual(['terminal:1', 'terminal:2', 'a.py', 'b.py'])
  expect(document.activeElement?.tagName).not.toBe('INPUT')
  press('[data-row="b.py"] .tab-sheet-pick')
  expect(document.querySelector('.tab-sheet')!.classList.contains('shown')).toBe(false)
  expect(onSelect).not.toHaveBeenCalled()
  settle()
  expect(onSelect.mock.calls).toEqual([['b.py']])
  expect(document.querySelector('.tab-sheet')).toBeNull()
})

it('closes a file from the list, which stays open; the one in view gives way to the tab before it', () => {
  draw('terminal:2'); draw('b.py'); press('.phone-tab-name')
  press('[data-row="a.py"] .tab-sheet-close')
  expect(onClose.mock.calls).toEqual([['a.py']]); expect(onSelect).not.toHaveBeenCalled()
  press('[data-row="b.py"] .tab-sheet-close')
  expect(onSelect.mock.calls).toEqual([['terminal:2']]); expect(onClose).toHaveBeenLastCalledWith('b.py')
  expect(document.querySelector('.tab-sheet')!.classList.contains('shown')).toBe(true)
  // A session has no ×, as everywhere.
  expect(document.querySelectorAll('.tab-sheet-close')).toHaveLength(2)
})

it('offers a search only over many tabs', () => {
  draw('f0', Array.from({length: 9}, (_, i) => file(`f${i}`))); press('.phone-tab-name')
  expect(document.querySelector('.tab-sheet input')).not.toBeNull()
})
