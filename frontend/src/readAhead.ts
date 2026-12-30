import {readAhead} from './fileReads'
import {isAgentSession} from './sessionStatus'
import {useStore, viewerKey} from './store'
import {readPageAhead} from './components/Terminal/conversationPages'
import {readAsText} from './components/Viewer/openFile'

const REST = 70, MOST = 1024 * 1024   // ms the pointer rests on it first; bytes a file may have

function warm(el: HTMLElement) {
  const {warmSession: id, warmFile: path, warmSize} = el.dataset, state = useStore.getState()
  if (id && isAgentSession(state.sessions[id])) void readPageAhead(id)
  if (!path || !readAsText(path, Number(warmSize) || 0) || (Number(warmSize) || 0) > MOST) return
  const open = state._viewerState[viewerKey(state)]?.tabs.find(tab => tab.path === path)
  if (!open || open.missing) readAhead(path)
}

/** What a click would open is asked for as the pointer comes to rest on it
 *  (`data-warm-session`, `data-warm-file`): the click then waits for less of
 *  the round trip, or none. A finger gives no such notice, and one that
 *  scrolls a list would fetch files nobody asked for. */
export function installReadAhead() {
  let over: HTMLElement | null = null, timer = 0
  const at = (event: PointerEvent) => (event.target as Element | null)?.closest?.<HTMLElement>('[data-warm-session],[data-warm-file]') || null
  const enter = (event: PointerEvent) => {
    const el = event.pointerType === 'touch' ? null : at(event)
    if (el === over) return
    window.clearTimeout(timer); over = el
    if (el) timer = window.setTimeout(() => warm(el), REST)
  }
  const press = (event: PointerEvent) => {
    const el = at(event)
    if (el && (event.pointerType !== 'touch' || el.dataset.warmSession)) warm(el)
  }
  document.addEventListener('pointerover', enter, {passive: true})
  document.addEventListener('pointerdown', press, {passive: true})
  return () => { window.clearTimeout(timer); document.removeEventListener('pointerover', enter); document.removeEventListener('pointerdown', press) }
}
