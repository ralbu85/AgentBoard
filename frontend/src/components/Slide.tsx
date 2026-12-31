import {useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode} from 'react'
import {createPortal} from 'react-dom'

const TIME = 240   // ms, as in index.css (.slide)
const START = 10   // px before a finger is taken to drag rather than tap or scroll

/** A finger let go of something it dragged `by` px out of `size`, `ms` after it
 *  began: whether that sends it on its way, by distance or as a flick. */
export const letGo = (by: number, size: number, ms: number) => by > size * .35 || by > 24 && by / Math.max(ms, 1) > .5

/** Runs once what was just set is on the screen: a panel already on its way out
 *  keeps moving while the page draws something heavy (the browser moves it, not the page). */
export const afterPaint = (run: () => void) => { requestAnimationFrame(() => window.setTimeout(run)) }

/** Something picked in a list that a phone lays over the work: there the list goes
 *  first and the page draws behind it; drawn first, the tap stood unanswered. */
export const leaveFirst = (leave: () => void, run: () => void) => {
  if (window.innerWidth <= 768) { leave(); afterPaint(run) } else { run(); leave() }
}

/** What opens over the work on a phone: the session list and the files from the
 *  left, the tabs from below. It slides in and out, follows a finger back to
 *  where it came from, and a tap beside it closes it. */
export function Slide({open, from, label, className = '', onClose, children}: {
  open: boolean; from: 'left' | 'bottom'; label: string; className?: string; onClose: () => void; children: ReactNode
}) {
  const [mounted, setMounted] = useState(open), [shown, setShown] = useState(false)
  if (open && !mounted) setMounted(true)
  const panel = useRef<HTMLDivElement>(null), backdrop = useRef<HTMLDivElement>(null)
  const drag = useRef<{x: number; y: number; at: number; by: number; on: boolean} | null>(null), dragged = useRef(false)
  useLayoutEffect(() => {
    if (!mounted) return
    if (open) { panel.current?.getBoundingClientRect(); setShown(true); return }   // laid out off the screen first, so it has somewhere to come from
    setShown(false)
    const timer = window.setTimeout(() => setMounted(false), TIME)
    return () => window.clearTimeout(timer)
  }, [open, mounted])
  if (!mounted) return null

  const rest = () => {
    for (const el of [panel.current, backdrop.current]) if (el) el.style.cssText = ''
    drag.current = null
  }
  const down = (event: PointerEvent) => {
    dragged.current = false
    if (event.pointerType === 'mouse' || from === 'bottom' && !(event.target as Element).closest('.slide-grab')) return
    drag.current = {x: event.clientX, y: event.clientY, at: event.timeStamp, by: 0, on: false}
  }
  const move = (event: PointerEvent) => {
    const now = drag.current, el = panel.current
    if (!now || !el) return
    const across = now.x - event.clientX, along = event.clientY - now.y
    const by = from === 'left' ? across : along, other = from === 'left' ? along : across
    if (!now.on) {
      if (Math.hypot(across, along) < START) return
      if (by < Math.abs(other) * 1.2) { drag.current = null; return }   // it scrolls the list
      now.on = dragged.current = true
      el.setPointerCapture?.(event.pointerId)
    }
    now.by = Math.max(0, by)
    const size = from === 'left' ? el.offsetWidth : el.offsetHeight
    el.style.cssText = `transition:none;transform:translate${from === 'left' ? `X(${-now.by}px)` : `Y(${now.by}px)`}`
    if (backdrop.current) backdrop.current.style.cssText = `transition:none;opacity:${1 - Math.min(1, now.by / (size || 1))}`
  }
  const up = (event: PointerEvent) => {
    const now = drag.current, el = panel.current
    if (!now?.on || !el) { drag.current = null; return }
    const away = letGo(now.by, from === 'left' ? el.offsetWidth : el.offsetHeight, event.timeStamp - now.at)
    rest()
    if (away) onClose()
  }
  return createPortal(<>
    <div ref={backdrop} className={`slide-backdrop${shown ? ' shown' : ''}`} onClick={onClose} />
    <div ref={panel} className={`slide from-${from}${shown ? ' shown' : ''} ${className}`} role="dialog" aria-label={label}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={rest}
      onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}
      onClickCapture={(event: MouseEvent) => { if (dragged.current) { dragged.current = false; event.preventDefault(); event.stopPropagation() } }}>
      {children}
    </div>
  </>, document.body)
}
