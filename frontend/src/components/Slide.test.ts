import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {Slide, leaveFirst, letGo} from './Slide'

let root: Root, host: HTMLDivElement
const close = vi.fn()
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); close.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const draw = (open: boolean, from: 'left' | 'bottom' = 'left') => act(() => root.render(createElement(Slide, {open, from, label: '목록', onClose: close, children:
  createElement('div', null, createElement('div', {className: 'slide-grab'}, '손잡이'), createElement('button', {className: 'row', onClick: clicked}, '줄'))})))
const clicked = vi.fn()
const panel = () => document.querySelector<HTMLElement>('.slide')
const touch = (type: string, target: Element, x: number, y: number) => act(() => {
  const event = new MouseEvent(type, {bubbles: true, clientX: x, clientY: y}) as MouseEvent & {pointerType?: string}
  Object.defineProperty(event, 'pointerType', {value: 'touch'})
  target.dispatchEvent(event)
})
const sized = () => { Object.defineProperty(panel()!, 'offsetWidth', {value: 300}); Object.defineProperty(panel()!, 'offsetHeight', {value: 400}) }

it('is on the page only while it is open or on its way out', () => {
  draw(false); expect(panel()).toBeNull()
  draw(true); expect(panel()!.classList.contains('shown')).toBe(true)
  draw(false); expect(panel()!.classList.contains('shown')).toBe(false)
  act(() => { vi.advanceTimersByTime(300) }); expect(panel()).toBeNull()
})

it('follows a finger back to where it came from, and stays when it is let go early', () => {
  draw(true); sized()
  const row = document.querySelector('.row')!
  touch('pointerdown', row, 250, 100); touch('pointermove', row, 100, 104)
  expect(panel()!.style.transform).toBe('translateX(-150px)')
  touch('pointerup', row, 100, 104)
  expect(close).toHaveBeenCalledTimes(1)
  expect(panel()!.style.transform).toBe('')
  // That finger pressed nothing on its way.
  clicked.mockReset(); act(() => { row.dispatchEvent(new MouseEvent('click', {bubbles: true})) }); expect(clicked).not.toHaveBeenCalled()
  act(() => { row.dispatchEvent(new MouseEvent('click', {bubbles: true})) }); expect(clicked).toHaveBeenCalledTimes(1)
})

it('leaves a finger that goes up or down to the list, and a sheet moves by its handle only', () => {
  draw(true); sized()
  const row = document.querySelector('.row')!
  touch('pointerdown', row, 250, 100); touch('pointermove', row, 240, 160); touch('pointermove', row, 60, 160); touch('pointerup', row, 60, 160)
  expect(close).not.toHaveBeenCalled(); expect(panel()!.style.transform).toBe('')
  act(() => root.unmount()); root = createRoot(host)
  draw(true, 'bottom'); sized()
  touch('pointerdown', document.querySelector('.row')!, 100, 100); touch('pointermove', document.querySelector('.row')!, 100, 400); touch('pointerup', document.querySelector('.row')!, 100, 400)
  expect(close).not.toHaveBeenCalled()
  const grab = document.querySelector('.slide-grab')!
  touch('pointerdown', grab, 100, 100); touch('pointermove', grab, 100, 300); touch('pointerup', grab, 100, 300)
  expect(close).toHaveBeenCalledTimes(1)
})

it('goes by how far it was dragged, or by a flick', () => {
  expect(letGo(120, 300, 900)).toBe(true)
  expect(letGo(60, 300, 900)).toBe(false)
  expect(letGo(60, 300, 80)).toBe(true)
  expect(letGo(12, 300, 5)).toBe(false)
})

it('takes the list away before the page draws what was picked, on a phone only', () => {
  const order: string[] = [], pick = () => leaveFirst(() => order.push('list goes'), () => order.push('page draws'))
  pick(); expect(order).toEqual(['page draws', 'list goes'])
  order.length = 0; vi.stubGlobal('innerWidth', 390)
  pick(); expect(order).toEqual(['list goes'])
  vi.advanceTimersByTime(50); expect(order).toEqual(['list goes', 'page draws'])
})
