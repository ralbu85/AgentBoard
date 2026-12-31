import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {glide, gliding, halt, scrollsItself, turn} from './smoothScroll'

// A view of 400px over 4000px, its frames run by hand 16 ms apart.
let now = 0, frames: Map<number, FrameRequestCallback>, seq = 0, height = 4000, el: HTMLElement
const run = (n = 1) => { for (let i = 0; i < n; i++) { now += 16; const due = [...frames.values()]; frames.clear(); due.forEach(frame => frame(now)) } }
const wheel = (deltaY: number, deltaMode = 0) => ({deltaY, deltaMode}) as WheelEvent
beforeEach(() => {
  now = 0; seq = 0; height = 4000; frames = new Map()
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => { frames.set(++seq, frame); return seq })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  el = document.createElement('div'); document.body.append(el)
  let top = 0
  Object.defineProperties(el, {clientHeight: {value: 400}, scrollHeight: {get: () => height},
    scrollTop: {get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, height - 400)) }}})
})
afterEach(() => { el.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('glides to a place in small steps and is there in a quarter of a second', () => {
  el.scrollTop = 1000; glide(el, 1200)
  const at: number[] = []
  while (gliding(el)) { run(); at.push(el.scrollTop) }
  expect(at.every((top, i) => top > (at[i - 1] ?? 1000) && top - (at[i - 1] ?? 1000) < 60)).toBe(true)
  expect(el.scrollTop).toBe(1200)
  expect(now).toBeLessThan(450)
  // Most of the way is done early: what is left at 250 ms is not seen as waiting.
  expect(at[Math.floor(250 / 16)]).toBeGreaterThan(1195)
})
it('follows an end that moves on, and shows only the last stretch of a long way', () => {
  glide(el, () => el.scrollHeight - el.clientHeight)
  expect(el.scrollTop).toBe(3000)
  run(3); height = 4300
  while (gliding(el)) run()
  expect(el.scrollTop).toBe(3900)
})
it('gives way to anyone else who scrolls', () => {
  el.scrollTop = 1000; glide(el, 1500); run(3)
  el.scrollTop = 700; run(5)
  expect([el.scrollTop, gliding(el)]).toEqual([700, false])
  glide(el, 900); run(2); halt(el)
  const at = el.scrollTop; run(5)
  expect(el.scrollTop).toBe(at)
})
it('adds up a wheel\'s notches, takes a trackpad\'s steps as they come, and says when it is at an end', () => {
  el.scrollTop = 1000
  turn(el, wheel(100)); run(2)
  expect(el.scrollTop).toBeGreaterThan(1010); expect(el.scrollTop).toBeLessThan(1100)
  turn(el, wheel(100))
  while (gliding(el)) run()
  expect(el.scrollTop).toBe(1200)
  turn(el, wheel(-7)); run()
  expect(el.scrollTop).toBe(1193)
  while (gliding(el)) run()
  el.scrollTop = 0
  expect([turn(el, wheel(-100)), turn(el, wheel(3, 1))]).toEqual([false, true])   // three lines, as Firefox counts
  while (gliding(el)) run()
  expect(el.scrollTop).toBe(60)
})
it('comes to rest on a row, and says so to what draws the rows', () => {
  const drawn: boolean[] = []
  el.scrollTop = 190
  turn(el, wheel(-30), {row: 19, drawn: over => { drawn.push(over) }})
  while (gliding(el)) run()
  run()
  expect(el.scrollTop).toBe(152)
  expect([drawn[0], drawn[drawn.length - 1], drawn.filter(Boolean).length]).toEqual([false, true, 1])
})
it('knows what scrolls by itself', () => {
  const inner = document.createElement('div'), text = document.createElement('span')
  el.append(inner); inner.append(text)
  expect(scrollsItself(text, el)).toBe(false)
  inner.style.overflowY = 'auto'
  Object.defineProperties(inner, {clientHeight: {value: 100}, scrollHeight: {value: 300}})
  expect(scrollsItself(text, el)).toBe(true)
})
