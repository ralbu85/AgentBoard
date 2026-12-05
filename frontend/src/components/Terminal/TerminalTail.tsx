import {useEffect, useRef, useState} from 'react'
import {api} from '../../api'
import {connectListeners, screenListeners, send, setScreenOnly, type ScreenFrame} from '../../ws'
import {MobileTerminalView} from './MobileTerminalView'
import {reflowFrame} from './reflow'
import {choices, tailFrame} from './terminalTail'

const FONT = 13, LINE = 1.3

/** The live bottom of an agent's terminal under its conversation: status,
 *  input box and any question it asks. It needs only the screen rows, so the
 *  server sends them instead of the 2000-row history (`screen-only`). */
export function TerminalTail({sessionId}: {sessionId: string}) {
  const host = useRef<HTMLDivElement>(null)
  const [options, setOptions] = useState<{key: string; label: string}[]>([])
  useEffect(() => {
    const el = host.current!
    const view = new MobileTerminalView(el)
    let last: ScreenFrame | undefined
    const paint = () => {
      if (!last || !el.isConnected) return
      const frame = tailFrame(last.data, last.rows || 40, last.wrappedRows || [], last.snapshot)
      const cols = Math.max(20, Math.floor((el.clientWidth - 16) / view.measure(FONT, LINE).width))
      const out = reflowFrame(frame.data, cols, frame.rows, frame.wrappedRows, 'phone')
      view.render(out.lines, undefined, true, out.copyRows)
      const next = choices(frame.plain)
      setOptions(previous => previous.length === next.length && previous.every((o, i) => o.key === next[i].key && o.label === next[i].label) ? previous : next)
    }
    const listener = (frame: ScreenFrame) => { last = frame; paint() }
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
    return () => {
      listeners!.delete(listener)
      if (!listeners!.size) screenListeners.delete(sessionId)
      connectListeners.delete(join)
      window.clearInterval(renew)
      document.removeEventListener('visibilitychange', shown)
      resize.disconnect()
      send({type: 'viewport-release', id: sessionId})
      setScreenOnly(sessionId, false)
      view.dispose()
      el.replaceChildren()
    }
  }, [sessionId])
  return <div className="terminal-tail">
    {options.length > 0 && <div className="terminal-tail-choices" role="group" aria-label="에이전트의 질문에 답하기">
      {options.map(option => <button key={option.key} className="btn" onClick={() => void api.key(sessionId, option.key)} title={`${option.key}번 선택`}>
        <span className="terminal-tail-key">{option.key}</span>{option.label}
      </button>)}
      <button className="btn" onClick={() => void api.key(sessionId, 'Escape')} title="질문 닫기 (Esc)">취소</button>
    </div>}
    <div ref={host} className="terminal-tail-screen" aria-label="터미널 아래쪽 (실시간)" />
  </div>
}
