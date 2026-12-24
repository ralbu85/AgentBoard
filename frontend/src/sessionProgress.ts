import {create} from 'zustand'
import {sessionLabel} from './store'
import {isShell} from './sessionStatus'
import type {Progress, Session} from './types'

/** What a session is doing, in one line and the same way whatever runs in it:
 *  what its agent waits for, else what it said last, else what it is on. */
export function progressLine(session: Session, status: string | null | undefined, progress?: Progress) {
  if (progress?.request !== undefined) {   // its agent's conversation was found
    const {said, doing, request} = progress
    return (status === 'waiting' ? doing || said : said || doing) || (request ? `요청: ${request}` : '아직 요청이 없습니다')
  }
  if (!session.process || session.status !== 'running' || /claude|codex|agy|antigravity/i.test(session.process)) return ''
  return isShell(session.process) ? '명령을 기다립니다' : `${session.process} 실행 중`
}

/** All of it, for the card over a session's name (`data-tip`). */
export function sessionTip(session: Session, status: string | null | undefined, progress: Progress | undefined, state: string, shown: boolean) {
  const at = Date.parse(progress?.at || ''), line = progressLine(session, status, progress)
  return [sessionLabel(session),
    ...(shown ? [progress?.request && !line.startsWith('요청: ') ? `요청: ${progress.request}` : '', line] : []),
    [state, at ? new Date(at).toLocaleString('ko-KR', {month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit'}) : ''].filter(Boolean).join(' · '),
  ].filter(Boolean).join('\n')
}

const KEY = 'agentboard.sessions.progress'
const read = () => { try { return localStorage.getItem(KEY) !== 'off' } catch { return true } }
/** Whether this device shows what sessions are doing: put away while others see the screen. */
export const useProgressShown = create<{shown: boolean; toggle: () => void}>((set, get) => ({
  shown: read(),
  toggle: () => {
    const shown = !get().shown
    try { localStorage.setItem(KEY, shown ? 'on' : 'off') } catch { /* private mode: until the page is left */ }
    set({shown})
  },
}))
