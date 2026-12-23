import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {HoverTip} from './HoverTip'

let root: Root, host: HTMLDivElement
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(createElement('div', null, createElement(HoverTip),
    createElement('div', {id: 'a', 'data-tip': '긴 이름_1217.xlsx\n/w/회의/긴 이름_1217.xlsx'}, createElement('span', {id: 'in'}), createElement('button', {id: 'x', title: '탭 닫기'})),
    createElement('div', {id: 'b', 'data-tip': 'b.md\n/w/b.md'}), createElement('div', {id: 'plain'}))))
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })
const fire = (id: string, type: string, more: object = {}) => act(() => { host.querySelector('#' + id)!.dispatchEvent(Object.assign(new Event(type, {bubbles: true}), {pointerType: 'mouse', relatedTarget: null, ...more})) })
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

it('leaves a control inside to its own words, and a finger alone', () => {
  fire('x', 'pointerover'); wait(300)
  expect(tip()).toBeNull()
  fire('b', 'pointerover', {pointerType: 'touch'}); wait(300)
  expect(tip()).toBeNull()
})
