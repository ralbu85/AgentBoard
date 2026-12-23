import {useEffect, useLayoutEffect, useRef, useState, type MouseEvent} from 'react'
import {createPortal} from 'react-dom'
import {create} from 'zustand'
import {api} from '../api'
import {endSession} from '../endedSessions'
import {completionKey, sessionLabel, useStore} from '../store'
import {send} from '../ws'
import {WorkbenchIcon} from './WorkbenchIcon'

/** What can be done with a session, where the session is: the ⋯ on its row in the
 *  left list and on its tab, or a right click on either. */

interface At {id: string; left: number; top: number; bottom: number}
const useMenu = create<{at: At | null}>(() => ({at: null}))
const close = () => useMenu.setState({at: null})

/** For `onContextMenu`. */
export const sessionMenuAt = (id: string) => (event: MouseEvent) => {
  event.preventDefault(); event.stopPropagation()
  useMenu.setState({at: {id, left: event.clientX, top: event.clientY, bottom: event.clientY}})
}

export function SessionMenuButton({id, name}: {id: string; name: string}) {
  const open = useMenu(s => s.at?.id === id)
  return <button type="button" className="session-more" aria-haspopup="menu" aria-expanded={open} aria-label={`${name} 세션 메뉴`} title="이름 바꾸기 · 숨기기 · 종료"
    onPointerDown={event => event.stopPropagation()}
    onClick={event => {
      event.stopPropagation()
      const {left, top, bottom} = event.currentTarget.getBoundingClientRect()
      useMenu.setState({at: open ? null : {id, left, top, bottom}})
    }}><WorkbenchIcon name="more" /></button>
}

function Menu({at}: {at: At}) {
  const session = useStore(s => s.sessions[at.id]), titles = useStore(s => s.titles)
  const hidden = useStore(s => !!s.sessions[at.id] && s.hiddenSessions.includes(completionKey(s.sessions[at.id])))
  const offline = useStore(s => s.connection !== 'online' || s.effectiveState(at.id) === 'disconnected')
  const list = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({left: at.left, top: at.bottom + 4}), [naming, setNaming] = useState(false)
  useLayoutEffect(() => {
    const {width, height} = list.current!.getBoundingClientRect()
    setPlace({left: Math.max(8, Math.min(at.left, window.innerWidth - width - 8)),
      top: at.bottom + 4 + height > window.innerHeight - 8 ? Math.max(8, at.top - height - 4) : at.bottom + 4})
    list.current!.querySelector<HTMLElement>('input, button')?.focus()
  }, [at, naming])
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!list.current?.contains(event.target as Node)) close() }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape, true)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape, true) }
  }, [])
  useEffect(() => { if (!session) close() }, [session])   // ended elsewhere while the menu was open
  if (!session) return null
  const name = sessionLabel(session, titles), running = session.status === 'running'
  const item = (icon: 'pencil' | 'eye' | 'eye-off' | 'stop' | 'close', label: string, hint: string, run: () => void, disabled = false) =>
    <button className="ctx-menu-item session-menu-item" role="menuitem" disabled={disabled} onClick={run}>
      <WorkbenchIcon name={icon} /><span>{label}<small>{hint}</small></span></button>
  const rename = (value: string) => { send({type: 'title', id: at.id, title: value.trim().slice(0, 200)}); close() }
  return createPortal(<div ref={list} className="ctx-menu session-menu" role="menu" aria-label={`${name} 세션`} style={place}>
    {naming
      ? <form className="session-menu-name" onSubmit={event => { event.preventDefault(); rename(new FormData(event.currentTarget).get('name') as string) }}>
        <input name="name" aria-label="세션 이름" defaultValue={titles[at.id] || name} maxLength={200} onFocus={event => event.currentTarget.select()}
          onKeyDown={event => { if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault() }} />
        <button className="btn btn-primary btn-xs">저장</button>
        <small>비워 두면 하는 일에 따라 이름이 자동으로 붙습니다.</small>
      </form>
      : <>
        <p className="session-menu-title">{name}</p>
        {item('pencil', '이름 바꾸기', '모든 기기에 같이 보입니다', () => setNaming(true), offline)}
        {hidden
          ? item('eye', '다시 보이기', '탭과 왼쪽 목록에 다시 나타납니다', () => { useStore.getState().setSessionHidden(at.id, false); close() })
          : item('eye-off', '숨기기', '목록에서만 빠지고 계속 실행됩니다', () => { useStore.getState().setSessionHidden(at.id, true); close() })}
        {running
          ? item('stop', '종료', '에이전트의 대화는 나중에 이어서 열 수 있습니다', () => { close(); void endSession(at.id) }, offline)
          : item('close', '목록에서 지우기', '이미 끝난 세션입니다', () => { close(); void api.remove(at.id).then(result => { if (result.ok !== false && (session.host || 'local') === 'local') useStore.getState().removeSession(at.id) }) }, offline)}
      </>}
  </div>, document.body)
}

/** Drawn once, in the app. */
export function SessionMenu() {
  const at = useMenu(s => s.at)
  return at ? <Menu key={`${at.id} ${at.left} ${at.top}`} at={at} /> : null
}
