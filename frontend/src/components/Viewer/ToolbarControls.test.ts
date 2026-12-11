import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {PageControl} from './ToolbarControls'

let root: Root, host: HTMLDivElement
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const typeIn = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', {bubbles: true}))
})
const press = (input: HTMLInputElement, key: string) => act(() => { input.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})) })

it('goes to a typed page on Enter, leaves it on Esc, and steps with the arrows', () => {
  const go = vi.fn()
  act(() => root.render(createElement(PageControl, {page: 3, count: 12, onGo: go})))
  const input = host.querySelector('input')!
  expect(input.value).toBe('3')
  expect(host.textContent).toContain('/ 12')
  act(() => input.focus())
  typeIn(input, '7a')
  expect(input.value).toBe('7')
  press(input, 'Enter')
  expect(go).toHaveBeenLastCalledWith(7)
  expect(input.value).toBe('3')   // the page shown is the viewer's, until it moves
  act(() => input.focus())
  typeIn(input, '9')
  press(input, 'Escape')
  expect(go).toHaveBeenCalledTimes(1)
  expect(input.value).toBe('3')
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="다음 페이지"]')!.click())
  expect(go).toHaveBeenLastCalledWith(4)
  act(() => root.render(createElement(PageControl, {page: 1, count: 12, onGo: go})))
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="이전 페이지"]')!.disabled).toBe(true)
})
