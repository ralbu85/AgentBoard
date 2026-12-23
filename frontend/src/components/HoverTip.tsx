import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'

const WAIT = 250, NEXT = 400   // ms before the first; one shown just now is followed at once
interface At {text: string; left: number; top: number; bottom: number}

/** What a shortened name says in full, as soon as the pointer rests on it: any
 *  element with `data-tip` (its first line the name, the rest where it is). The
 *  browser's own tooltip comes after a second or so, small, and wraps nothing.
 *  Drawn once, in the app. */
export function HoverTip() {
  const [at, setAt] = useState<At | null>(null), [place, setPlace] = useState({left: 0, top: 0})
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let over: HTMLElement | null = null, timer = 0, showing = false, hidden = 0
    const hide = () => {
      window.clearTimeout(timer)
      if (showing) { showing = false; hidden = Date.now(); setAt(null) }
    }
    const enter = (event: PointerEvent) => {
      // A control inside (a tab's ×, a count) says its own.
      const found = event.pointerType === 'touch' ? null : (event.target as Element).closest?.<HTMLElement>('[data-tip],[title],button')
      const anchor = found?.dataset.tip ? found : null
      if (anchor === over) return
      hide(); over = anchor
      if (anchor) timer = window.setTimeout(() => {
        if (!anchor.isConnected || !anchor.dataset.tip) return
        const {left, top, bottom} = anchor.getBoundingClientRect()
        showing = true
        setAt({text: anchor.dataset.tip, left, top, bottom})
      }, Date.now() - hidden < NEXT ? 0 : WAIT)
    }
    const leave = (event: PointerEvent) => { if (!event.relatedTarget) { hide(); over = null } }   // out of the page, or into a frame
    document.addEventListener('pointerover', enter); document.addEventListener('pointerout', leave)
    // Pressed, dragged, turned or typed at: out of the way until the pointer comes again.
    const away = ['pointerdown', 'dragstart', 'wheel', 'keydown'] as const
    for (const type of away) document.addEventListener(type, hide, {capture: true, passive: true})
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerover', enter); document.removeEventListener('pointerout', leave)
      for (const type of away) document.removeEventListener(type, hide, {capture: true})
    }
  }, [])
  useLayoutEffect(() => {
    if (!at) return
    const {width, height} = card.current!.getBoundingClientRect()
    setPlace({left: Math.max(8, Math.min(at.left, window.innerWidth - width - 8)),
      top: at.bottom + 6 + height > window.innerHeight - 8 ? Math.max(8, at.top - height - 6) : at.bottom + 6})
  }, [at])
  if (!at) return null
  const [name, ...rest] = at.text.split('\n').filter(Boolean)
  return createPortal(<div ref={card} className="hover-tip" role="tooltip" style={place}>
    <strong>{name}</strong>{rest.map((line, i) => <span key={i}>{line}</span>)}
  </div>, document.body)
}
