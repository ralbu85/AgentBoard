import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {isCut} from './FileName'

const WAIT = 250, NEXT = 400   // ms before the first; one shown just now is followed at once
const HOLD = 400, DRIFT = 10   // ms a finger rests on it, and the px it may move meanwhile
interface At {text: string; left: number; top: number; bottom: number; side: number; touch: boolean}

/** What a shortened name says in full, as soon as the pointer rests on it, or a
 *  finger does: any element with `data-tip` (its first line the name, the rest
 *  where it is); with `data-tip-cut` too, only while its name is cut. The
 *  browser's own tooltip comes after a second or so, small, wraps nothing and
 *  never comes to a finger. Drawn once, in the app. */
export function HoverTip() {
  const [at, setAt] = useState<At | null>(null), [place, setPlace] = useState({left: 0, top: 0})
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let over: HTMLElement | null = null, timer = 0, showing = false, hidden = 0
    const hide = () => {
      window.clearTimeout(timer)
      if (showing) { showing = false; hidden = Date.now(); setAt(null) }
    }
    // A control inside (a tab's ×, a count) says its own.
    const tipAt = (target: EventTarget | null) => {
      const found = (target as Element).closest?.<HTMLElement>('[data-tip],[title],button')
      return found?.dataset.tip ? found : null
    }
    const show = (anchor: HTMLElement, touch = false) => {
      if (!anchor.isConnected || !anchor.dataset.tip || anchor.dataset.tipCut !== undefined && !isCut(anchor)) return false
      const {left, top, bottom} = anchor.getBoundingClientRect()
      showing = true
      setAt({text: anchor.dataset.tip, left, top, bottom, side: anchor.closest('.explorer-column')?.getBoundingClientRect().right || 0, touch})
      return true
    }
    const enter = (event: PointerEvent) => {
      const anchor = event.pointerType === 'touch' ? null : tipAt(event.target)
      if (anchor === over) return
      hide(); over = anchor
      if (anchor) timer = window.setTimeout(() => show(anchor), Date.now() - hidden < NEXT ? 0 : WAIT)
    }
    const leave = (event: PointerEvent) => {   // out of the page, or into a frame; a finger lifted leaves it to be read
      if (!event.relatedTarget && event.pointerType !== 'touch') { hide(); over = null }
    }
    // Pressed, dragged, turned or typed at: out of the way until the pointer comes again.
    const away = () => { hide(); hidden = 0 }

    // A finger that rests on it shows it, until the next touch; that press then opens nothing.
    let press: {anchor: HTMLElement; x: number; y: number} | null = null, held = false, dragging = false
    const rest = () => { if (press && !held) { window.clearTimeout(timer); held = show(press.anchor, true) } }
    const down = (event: PointerEvent) => {
      away(); held = dragging = false; press = null
      const anchor = event.pointerType === 'touch' ? tipAt(event.target) : null
      if (anchor) { press = {anchor, x: event.clientX, y: event.clientY}; timer = window.setTimeout(rest, HOLD) }
    }
    const moved = (event: MouseEvent) => !!press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRIFT
    const drift = (event: PointerEvent) => { if (!held && moved(event)) { hide(); press = null } }
    const lift = () => { if (!held) hide(); press = null }
    const cancel = () => { if (press && !dragging) { hide(); press = null } }   // it scrolls the list
    // The same press picks a tab up to drag it: the name goes once the tab is on its way.
    const drag = () => { if (press) { rest(); dragging = true } else away() }
    const dragged = (event: DragEvent) => { if (dragging && moved(event)) hide() }
    const click = (event: MouseEvent) => { if (held) { held = false; event.preventDefault(); event.stopPropagation() } }
    const menu = (event: MouseEvent) => {   // a session's own menu comes first
      if (press) { if (event.defaultPrevented) hide(); else event.preventDefault() }
    }
    const first = {capture: true, passive: true}
    const listeners: [string, (event: any) => void, AddEventListenerOptions?][] = [
      ['pointerover', enter], ['pointerout', leave], ['pointerdown', down, first], ['wheel', away, first], ['keydown', away, first],
      ['pointermove', drift, first], ['pointerup', lift, first], ['pointercancel', cancel, first],
      ['dragstart', drag, first], ['dragover', dragged, first], ['click', click, {capture: true}], ['contextmenu', menu],
    ]
    for (const [type, listener, options] of listeners) document.addEventListener(type, listener, options)
    return () => {
      window.clearTimeout(timer)
      for (const [type, listener, options] of listeners) document.removeEventListener(type, listener, options)
    }
  }, [])
  useLayoutEffect(() => {
    if (!at) return
    const {width, height} = card.current!.getBoundingClientRect(), {innerWidth, innerHeight} = window
    const left = Math.max(8, Math.min(at.left, innerWidth - width - 8)), above = at.top - height - 6, below = at.bottom + 6
    // Beside the explorer's column, where it covers none of the rows below; over a finger, which would cover it.
    if (!at.touch && at.side && at.side + 6 + width <= innerWidth - 8) setPlace({left: at.side + 6, top: Math.max(8, Math.min(at.top - 5, innerHeight - height - 8))})
    else if (at.touch && above >= 8) setPlace({left, top: above})
    else setPlace({left, top: below + height > innerHeight - 8 ? Math.max(8, above) : below})
  }, [at])
  if (!at) return null
  const [name, ...rest] = at.text.split('\n').filter(Boolean)
  return createPortal(<div ref={card} className="hover-tip" role="tooltip" style={place}>
    <strong>{name}</strong>{rest.map((line, i) => <span key={i}>{line}</span>)}
  </div>, document.body)
}
