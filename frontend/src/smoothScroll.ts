/** Scrolling the browser doesn't move by itself: a view that follows its end, a
 *  jump to a place, a wheel turned over something beside what it should move,
 *  and the terminal, whose library steps a mouse's notch in one go. The view
 *  eases to its goal and gives way at once to whoever else scrolls it. */

const EASE = 55          // ms in which two thirds of what is left is covered
const NOTCH = 50         // px from which a wheel event is a mouse's notch; a trackpad sends its own small steps
const REST = 90          // ms without a wheel event after which it has stopped

interface Move {
  to: number | (() => number)
  at: number
  last: number
  time: number
  turned: number
  frame: number
  eased: boolean
  row: number            // a view drawn in whole rows comes to rest on one; 0 for any other
  drawn?: (over: boolean) => void   // each frame, before the view moves on; the last time with `over`
}
type Drawing = {row?: number; drawn?: (over: boolean) => void}
const moves = new WeakMap<HTMLElement, Move>()
const still = () => document.hidden || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
const end = (el: HTMLElement) => Math.max(0, el.scrollHeight - el.clientHeight)
const within = (el: HTMLElement, top: number) => Math.max(0, Math.min(end(el), top))

export const gliding = (el: HTMLElement) => moves.has(el)
export function halt(el: HTMLElement) {
  const move = moves.get(el)
  if (!move) return
  cancelAnimationFrame(move.frame)
  moves.delete(el)
  if (move.drawn) requestAnimationFrame(() => { if (!moves.has(el)) move.drawn!(true) })
}

function step(el: HTMLElement, move: Move, now: number) {
  // Moved by something else since: the reader's own scroll, or the terminal putting itself on a row.
  const moved = Math.abs(el.scrollTop - move.last)
  if (moved > Math.max(2, move.row * 1.5) || !el.isConnected) { halt(el); return }
  if (moved > 2) move.at = el.scrollTop
  move.drawn?.(false)
  const rest = now - move.turned > REST
  if (move.row && rest) move.to = Math.round(within(el, move.to as number) / move.row) * move.row
  const goal = within(el, typeof move.to === 'function' ? move.to() : move.to)
  move.at += (goal - move.at) * (move.eased || rest ? 1 - Math.exp(-Math.max(8, Math.min(50, now - move.time)) / EASE) : 1)
  const there = Math.abs(goal - move.at) < .5
  if (there) move.at = goal
  el.scrollTop = move.at
  move.last = el.scrollTop; move.time = now
  if (there && (!move.row || rest)) halt(el)
  else move.frame = requestAnimationFrame(time => step(el, move, time))
}

function start(el: HTMLElement, move: Omit<Move, 'at' | 'last' | 'time' | 'frame'>) {
  const at = el.scrollTop, now = performance.now()
  const next: Move = {...move, at, last: at, time: now, frame: 0}
  moves.set(el, next)
  next.frame = requestAnimationFrame(time => step(el, next, time))
}

/** Move to a place; one given as a function is asked for again as the page under it grows. */
export function glide(el: HTMLElement, to: number | (() => number), {row = 0, drawn}: Drawing = {}) {
  halt(el)
  const goal = within(el, typeof to === 'function' ? to() : to), far = goal - el.scrollTop, most = el.clientHeight * 1.5
  if (still()) { el.scrollTop = goal; return }
  // From far away only the last stretch is shown.
  if (Math.abs(far) > most) el.scrollTop = goal - Math.sign(far) * most
  start(el, {to, turned: 0, eased: true, row, drawn})
}

/** Turn a wheel on `el`. False when it is at that end already, for what is around it to move. */
export function turn(el: HTMLElement, event: WheelEvent, {row = 0, drawn}: Drawing = {}): boolean {
  const unit = event.deltaMode === 1 ? row || 20 : event.deltaMode === 2 ? el.clientHeight : 1
  const by = event.deltaY * unit, move = moves.get(el), from = typeof move?.to === 'number' ? move.to : el.scrollTop
  const to = within(el, from + by)
  if (!by || to === from && !move) return false
  if (still()) { halt(el); el.scrollTop = to; return true }
  const eased = Math.abs(by) >= NOTCH, turned = performance.now()
  if (move && typeof move.to === 'number') { move.to = to; move.eased = eased; move.turned = turned }
  else { halt(el); start(el, {to, turned, eased, row, drawn}) }
  return true
}

/** Whether something between `from` and `root` scrolls up and down by itself. */
export function scrollsItself(from: Element | null, root: Element): boolean {
  for (let el = from; el && el !== root; el = el.parentElement)
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true
  return false
}
