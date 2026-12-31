import {useCallback, useEffect, useMemo, useRef, useState, type RefObject} from 'react'
import {api} from '../../api'
import {connectListeners, screenListeners, send, setScreenOnly, type ScreenFrame} from '../../ws'
import {isMobileInputDevice} from './inputDevice'
import {MobileTerminalView} from './MobileTerminalView'
import {glide} from '../../smoothScroll'
import {noteKeys} from './agentRequests'
import {reflowFrame} from './reflow'
import {choices, tailFrame, typing} from './terminalTail'

const FONT = 13, LINE = 1.3
// Each session's last screen, shown until the current one comes.
const lastFrames = new Map<string, ScreenFrame>()
function keepFrame(id: string, frame: ScreenFrame) {
  lastFrames.delete(id); lastFrames.set(id, frame)
  if (lastFrames.size > 30) lastFrames.delete(lastFrames.keys().next().value!)
}

/** The live bottom of an agent's terminal under its conversation: status,
 *  input box and any question it asks. It needs only the screen rows, so the
 *  server sends them instead of the 2000-row history (`screen-only`).
 *  On a desktop it also takes the keyboard, as the terminal does: `keys` is a
 *  hidden field that a click here or in the conversation focuses. */
export function TerminalTail({sessionId, keys}: {sessionId: string; keys: RefObject<HTMLTextAreaElement | null>}) {
  const host = useRef<HTMLDivElement>(null)
  const [options, setOptions] = useState<{key: string; label: string}[]>([])
  const [typingHere, setTypingHere] = useState(false)
  const [composition, setComposition] = useState('')
  // The pane's `keys` moves to the next session's strip; this strip types only from its own field.
  const field = useRef<HTMLTextAreaElement | null>(null)
  const attach = useCallback((el: HTMLTextAreaElement | null) => { field.current = el; keys.current = el }, [keys])
  const type = useMemo(() => typing({
    get value() { return field.current?.value || '' },
    set value(text) { if (field.current) field.current.value = text },
  }, data => { noteKeys(sessionId, data); send({type: 'terminal-input', id: sessionId, data}) }), [sessionId])
  useEffect(() => {
    const el = host.current!
    const view = new MobileTerminalView(el)
    let last = lastFrames.get(sessionId), current = false, rows = 0, lower = 0
    const paint = () => {
      if (!last || !el.isConnected) return
      const frame = tailFrame(last.data, last.rows || 40, last.wrappedRows || [], last.snapshot)
      const cols = Math.max(20, Math.floor((el.clientWidth - 16) / view.measure(FONT, LINE).width))
      const out = reflowFrame(frame.data, cols, frame.rows, frame.wrappedRows, 'phone')
      // A status line that goes for a moment between two steps would move the whole conversation down and up.
      const now = out.lines.length
      if (now >= rows || rows - now > 3) { window.clearTimeout(lower); lower = 0; el.style.minHeight = '' }
      else if (!lower) {
        el.style.minHeight = `${el.clientHeight}px`
        lower = window.setTimeout(() => { lower = 0; rows = 0; el.style.minHeight = '' }, 1500)
      }
      if (!lower) rows = now
      view.render(out.lines, undefined, true, out.copyRows)
      const next = current ? choices(frame.plain) : []   // a question that may be answered by now gets no buttons
      setOptions(previous => previous.length === next.length && previous.every((o, i) => o.key === next[i].key && o.label === next[i].label) ? previous : next)
    }
    const listener = (frame: ScreenFrame) => { last = frame; current = true; keepFrame(sessionId, frame); paint() }
    let listeners = screenListeners.get(sessionId)
    if (!listeners) screenListeners.set(sessionId, listeners = new Set())
    listeners.add(listener)
    // A viewer gets the session's frames (lease renewed every 5 s, like a
    // terminal); `resync` answers with the current screen.
    const join = () => { if (!document.hidden) { send({type: 'viewport', id: sessionId, device: 'mobile'}); send({type: 'resync', id: sessionId}) } }
    setScreenOnly(sessionId, true)
    join()
    connectListeners.add(join)
    const renew = window.setInterval(() => { if (!document.hidden) send({type: 'viewport', id: sessionId, device: 'mobile'}) }, 5000)
    const shown = () => { if (!document.hidden) join() }
    document.addEventListener('visibilitychange', shown)
    const resize = new ResizeObserver(paint)
    resize.observe(el)
    paint()
    return () => {
      listeners!.delete(listener)
      if (!listeners!.size) screenListeners.delete(sessionId)
      connectListeners.delete(join)
      window.clearInterval(renew)
      window.clearTimeout(lower)
      document.removeEventListener('visibilitychange', shown)
      resize.disconnect()
      send({type: 'viewport-release', id: sessionId})
      setScreenOnly(sessionId, false)
      view.dispose()
      el.replaceChildren()
    }
  }, [sessionId])
  // Page keys move what is read, as they do in the terminal.
  const page = (up: boolean) => {
    const area = host.current?.closest('.terminal-pane-shell')?.querySelector<HTMLElement>('.conversation-scroll')
    if (area) glide(area, area.scrollTop + (up ? -0.9 : 0.9) * area.clientHeight)
  }
  return <div className={`terminal-tail${typingHere ? ' typing' : ''}`}>
    {!isMobileInputDevice() && <textarea ref={attach} className="terminal-tail-keys" aria-label="이 세션에 바로 입력"
      autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} tabIndex={-1}
      onFocus={() => setTypingHere(true)} onBlur={() => { setTypingHere(false); setComposition('') }}
      onKeyDown={event => {
        const e = event.nativeEvent
        if ((e.key === 'PageUp' || e.key === 'PageDown') && !e.ctrlKey && !e.altKey && !e.metaKey) { event.preventDefault(); page(e.key === 'PageUp'); return }
        if (type.key(e)) event.preventDefault()
      }}
      onInput={event => type.input((event.nativeEvent as InputEvent).isComposing)}
      onCompositionStart={() => type.compositionStart()}
      onCompositionUpdate={event => setComposition(event.data)}
      onCompositionEnd={() => { setComposition(''); type.compositionEnd() }}
      onPaste={event => { event.preventDefault(); type.paste(event.clipboardData.getData('text/plain')) }}/>}
    {typingHere && <span className="terminal-tail-typing" aria-hidden="true">{composition && <u>{composition}</u>}키보드 입력 중</span>}
    {options.length > 0 && <div className="terminal-tail-choices" role="group" aria-label="에이전트의 질문에 답하기">
      {options.map(option => <button key={option.key} className="btn" onClick={() => void api.key(sessionId, option.key)} title={`${option.key}번 선택`}>
        <span className="terminal-tail-key">{option.key}</span>{option.label}
      </button>)}
      <button className="btn" onClick={() => void api.key(sessionId, 'Escape')} title="질문 닫기 (Esc)">취소</button>
    </div>}
    <div ref={host} className="terminal-tail-screen" aria-label="터미널 아래쪽 (실시간)" />
  </div>
}
