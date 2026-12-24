import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {HoverTip} from './HoverTip'

let root: Root, host: HTMLDivElement
const opened = vi.fn()
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers(); opened.mockClear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(createElement('div', null, createElement(HoverTip),
    createElement('div', {id: 'a', 'data-tip': '긴 이름_1217.xlsx\n/w/회의/긴 이름_1217.xlsx'}, createElement('span', {id: 'in'}), createElement('button', {id: 'x', title: '탭 닫기'})),
    createElement('div', {id: 'b', 'data-tip': 'b.md\n/w/b.md'}), createElement('div', {id: 'plain'}),
    createElement('div', {id: 'row', 'data-tip': '줄인 이름.md', 'data-tip-cut': true, onClick: opened}, createElement('span', {className: 'cut-name'}, createElement('span', {id: 'head'}))))))
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
const fire = (id: string, type: string, more: object = {}) => act(() => { host.querySelector('#' + id)!.dispatchEvent(Object.assign(new Event(type, {bubbles: true, cancelable: true}), {pointerType: 'mouse', relatedTarget: null, ...more})) })
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const tip = () => { const card = document.querySelector('.hover-tip'); return card && [...card.children].map(line => line.textContent) }

it('says a name whole and where it is, once the pointer rests on it, and the next one at once', () => {
  fire('in', 'pointerover'); wait(200)
  expect(tip()).toBeNull()
  wait(60)
  expect(tip()).toEqual(['긴 이름_1217.xlsx', '/w/회의/긴 이름_1217.xlsx'])
  fire('b', 'pointerover'); wait(0)
  expect(tip()).toEqual(['b.md', '/w/b.md'])
  fire('plain', 'pointerover')
  expect(tip()).toBeNull()
})

it('goes on a press and stays away until the pointer comes again', () => {
  fire('a', 'pointerover'); wait(300)
  fire('a', 'pointerdown'); fire('in', 'pointerover'); wait(1000)
  expect(tip()).toBeNull()
  fire('plain', 'pointerover'); fire('a', 'pointerover'); wait(300)
  expect(tip()).not.toBeNull()
  fire('a', 'pointerout')   // into a frame, where no pointerover follows
  expect(tip()).toBeNull()
})

it('leaves a control inside to its own words, and a name that shows whole alone', () => {
  fire('x', 'pointerover'); wait(300)
  expect(tip()).toBeNull()
  fire('row', 'pointerover'); wait(300)
  expect(tip()).toBeNull()
  cut(); fire('plain', 'pointerover'); fire('row', 'pointerover'); wait(300)
  expect(tip()).toEqual(['줄인 이름.md'])
})

it('stays away while a list is turned under the pointer', () => {
  fire('a', 'pointerover'); wait(300)
  fire('a', 'wheel'); fire('b', 'pointerover'); wait(200)
  expect(tip()).toBeNull()
  wait(60)
  expect(tip()).toEqual(['b.md', '/w/b.md'])
})

const cut = () => Object.defineProperty(host.querySelector('#head')!, 'scrollWidth', {value: 90})
const finger = {pointerType: 'touch', clientX: 10, clientY: 10}
const lift = () => { fire('row', 'pointerup', finger); fire('row', 'pointerout', finger); fire('row', 'click') }

it('shows it to a finger that rests on it, until the next touch, and opens nothing by that', () => {
  cut()
  fire('row', 'pointerover', finger); fire('row', 'pointerdown', finger); wait(300)
  expect(tip()).toBeNull()
  wait(120); lift()
  expect(tip()).toEqual(['줄인 이름.md'])
  expect(opened).not.toHaveBeenCalled()
  // A tap opens, as ever.
  fire('row', 'pointerdown', finger); wait(80); lift()
  expect(tip()).toBeNull()
  expect(opened).toHaveBeenCalledOnce()
})

it('opens a name that shows whole however long it is pressed, and lets a finger scroll', () => {
  fire('row', 'pointerdown', finger); wait(600); lift()
  expect(opened).toHaveBeenCalledOnce()
  cut()
  fire('row', 'pointerdown', finger); fire('row', 'pointermove', {...finger, clientY: 30}); wait(600)
  expect(tip()).toBeNull()
  fire('row', 'pointerdown', finger); fire('row', 'pointercancel', finger); wait(600)
  expect(tip()).toBeNull()
})

it('goes on showing it to a press that also picks a tab up, until the tab is moved', () => {
  fire('b', 'pointerdown', finger); wait(300)
  fire('b', 'dragstart', finger); fire('b', 'pointercancel', finger); fire('b', 'dragover', finger)
  expect(tip()).toEqual(['b.md', '/w/b.md'])
  fire('b', 'dragover', {...finger, clientX: 60})
  expect(tip()).toBeNull()
})
