import {useEffect, useRef, type RefObject} from 'react'

/** ← → turn the pages of a PDF, a Hangul or Word document and the slides of a
 *  deck, wherever the reader clicked last: on the page, its toolbar, its tab or
 *  its name in the lists. The pane in use answers; typing, menus, dialogs and
 *  the tab strip's own arrows come first. */

const TYPED = 'input, select, textarea:not([readonly]), [contenteditable]:not([contenteditable="false"])'
const OWN_ARROWS = '[role=tablist], [role=menu], [role=menubar], [role=listbox], [role=separator], [role=slider], [role=dialog], dialog, audio, video, iframe'
const BY: Record<string, 1 | -1> = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}

/** Whether the browser would scroll `el` with this arrow: it has the keyboard, and room that way. */
export function canScroll(el: HTMLElement | null | undefined, by: 1 | -1, upright: boolean) {
  if (!el?.contains(document.activeElement)) return false
  const [at, end] = upright ? [el.scrollTop, el.scrollHeight - el.clientHeight] : [el.scrollLeft, el.scrollWidth - el.clientWidth]
  return by > 0 ? at < end - 2 : at > 2
}

/** A clicked tab keeps the focus, and the tab strip takes ← → for itself; a file
 *  opened from a list leaves it there. The page takes it when it shows, when its
 *  tab is clicked, and when `take` (returned) is called, unless something is being
 *  typed or a control was reached with the keyboard (it shows its focus ring), so
 *  the strip can still be walked. */
export function useTakeKeys(root: RefObject<HTMLElement | null>, focus: () => void, ready: unknown = true) {
  const latest = useRef(focus); latest.current = focus
  const take = useRef(() => {
    const el = root.current, pane = el?.closest('.leaf-pane'), at = document.activeElement
    if (!el || !pane || el.closest('[hidden]') || !(at instanceof HTMLElement)) return
    if (at !== el && at !== document.body) {
      if (at.closest(TYPED) || at.matches(':focus-visible')) return
      if (at.closest(OWN_ARROWS) && !(pane.contains(at) && at.matches('[role=tab][aria-selected=true]'))) return
    }
    if (pane.contains(at) || pane.classList.contains('focused-pane')) latest.current()
  }).current
  useEffect(() => {
    const pane = root.current?.closest('.leaf-pane'), kept = root.current?.closest('.viewer-kept')
    if (!pane) return
    const clicked = (e: Event) => { if (e.target instanceof Element && e.target.getAttribute('role') === 'tab') take() }
    const shown = new MutationObserver(take)   // a kept document in view again
    pane.addEventListener('focusin', clicked)
    if (kept) shown.observe(kept, {attributes: true, attributeFilter: ['hidden']})
    take()
    return () => { pane.removeEventListener('focusin', clicked); shown.disconnect() }
  }, [ready])
  return take
}

/** `turn` goes a page on or back and says whether it did (`upright`: with ↑ ↓);
 *  what it leaves is the browser's, or the document's own. `first`: ask before the
 *  document's editor, whose caret would take them. `own`: that editor's surface,
 *  whose hidden text field isn't typing to stop for. */
export function usePageKeys(root: RefObject<HTMLElement | null>, turn: (by: 1 | -1, upright: boolean) => boolean, {first = false, own = ''} = {}) {
  const latest = useRef(turn); latest.current = turn
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const by = BY[e.key], el = root.current, at = e.target instanceof Element ? e.target : null
      if (!by || !el || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (el.closest('[hidden]') || el.closest('.leaf-pane:not(.focused-pane)')) return
      const typed = at?.closest(TYPED)
      if (typed && !(own && el.contains(typed) && typed.matches(`${own} textarea`)) || at?.closest(OWN_ARROWS)) return
      if (!latest.current(by, e.key === 'ArrowUp' || e.key === 'ArrowDown')) return
      e.preventDefault(); e.stopPropagation()
    }
    window.addEventListener('keydown', key, first)
    return () => window.removeEventListener('keydown', key, first)
  }, [first, own])
}
