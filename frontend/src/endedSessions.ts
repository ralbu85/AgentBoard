import {api} from './api'
import {sessionLabel, useStore} from './store'
import {useToasts} from './toasts'
import {focusSession} from './spawn'

/** Ending a session and opening one again, the same from every place that offers it.
 *  An agent's conversation stays in its file, so an agent at rest ends without a
 *  question and the notice that says so opens it again; the server says what is
 *  worth asking about (`backend/ended.py`). */

export interface Ended {id: string; title: string; cwd: string; agent: string; endedAt: number}

const REASONS: Record<string, string> = {
  working: '작업 중입니다. 종료하면 하던 일이 멈추고, 쓰던 답변은 중간에 끊깁니다.',
  waiting: '답을 기다리고 있습니다.',
  terminal: '일반 터미널입니다. 종료하면 실행 중인 명령이 멈추고, 화면에 있던 내용은 되살릴 수 없습니다.',
  lost: '대화 기록을 찾지 못했습니다. 종료하면 앱에서 이어서 열 수 없습니다.',
}

export async function endSession(id: string): Promise<boolean> {
  const state = useStore.getState(), session = state.sessions[id]
  if (!session) return false
  const name = sessionLabel(session, state.titles), local = (session.host || 'local') === 'local'
  const sure = (reasons: string[]) => window.confirm(`“${name}”\n\n${reasons.join('\n')}\n\n종료할까요?`)
  // Another computer's session is not in this one's list to open again.
  if (!local && !sure([`${session.hostLabel || session.host}의 세션입니다. 종료하면 앱에서 이어서 열 수 없습니다.`])) return false
  let result = await api.kill(id, !local)
  if (result.asks) {
    if (!sure(result.asks.map((why: string) => REASONS[why] || why))) return false
    result = await api.kill(id, true)
  }
  if (!result.ok) return false
  if (local) useStore.getState().removeSession(id)
  const ended = result.ended as {id: string} | null | undefined
  useToasts.getState().push(`“${name}” 세션을 종료했습니다.`, 'info', ended ? {label: '이어서 열기', run: () => void reopenSession(ended.id)} : undefined)
  return true
}

export async function reopenSession(ended: string): Promise<boolean> {
  const result = await api.reopen(ended)
  try {
    if (!result.ok) throw new Error(result.detail || '이어서 열지 못했습니다. 연결 상태를 확인해 주세요.')
    return await focusSession(String(result.id))
  } catch (error) {
    useToasts.getState().push(error instanceof Error ? error.message : '이어서 열지 못했습니다.')
    return false
  }
}
