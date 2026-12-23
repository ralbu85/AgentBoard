import {api} from './api'
import {sessionLabel, useStore} from './store'
import {useToasts} from './toasts'
import {focusSession} from './spawn'

/** Ending a session and opening one again, the same from every place that offers it.
 *  An agent's conversation stays in its file, so an agent at rest ends without a
 *  question and the notice that says so opens it again; the server says what is
 *  worth asking about (`backend/ended.py`). */

export interface Ended {id: string; title: string; cwd: string; agent: string; endedAt: number; until?: number | null}
/** `usedAt`: the last request or answer; `asks`: what ending it would cost; `job`: a command that runs besides. */
export interface Use {usedAt: number; asks: string[]; job: string}

const REASONS: Record<string, string> = {
  working: '작업 중입니다. 종료하면 하던 일이 멈추고, 쓰던 답변은 중간에 끊깁니다.',
  waiting: '답을 기다리고 있습니다.',
  terminal: '일반 터미널입니다. 종료하면 화면에 있던 내용은 되살릴 수 없습니다.',
  lost: '대화 기록을 찾지 못했습니다. 종료하면 앱에서 이어서 열 수 없습니다.',
}
const reason = (why: string, job: string) => why === 'job' ? `뒤에서 명령이 실행 중입니다. 종료하면 함께 멈춥니다: ${job}` : REASONS[why] || why

export async function endSession(id: string): Promise<boolean> {
  const state = useStore.getState(), session = state.sessions[id]
  if (!session) return false
  const name = sessionLabel(session, state.titles), local = (session.host || 'local') === 'local'
  const sure = (reasons: string[]) => window.confirm(`“${name}”\n\n${reasons.join('\n')}\n\n종료할까요?`)
  // Another computer's session is not in this one's list to open again.
  if (!local && !sure([`${session.hostLabel || session.host}의 세션입니다. 종료하면 앱에서 이어서 열 수 없습니다.`])) return false
  let result = await api.kill(id, !local)
  if (result.asks) {
    if (!sure(result.asks.map((why: string) => reason(why, result.job || '')))) return false
    result = await api.kill(id, true)
  }
  if (!result.ok) return false
  if (local) useStore.getState().removeSession(id)
  const ended = result.ended as {id: string} | null | undefined
  useToasts.getState().push(`“${name}” 세션을 종료했습니다.`, 'info', ended ? {label: '이어서 열기', run: () => void reopenSession(ended.id)} : undefined)
  return true
}

/** End the sessions picked in the clean-up, asked about once and all together.
 *  One that would cost more by now than when it was picked is left running. */
export async function endSessions(picked: {id: string; use: Use}[], step: (done: number) => void): Promise<void> {
  const state = useStore.getState(), costly = picked.filter(one => one.use.asks.length)
  const name = (id: string) => sessionLabel(state.sessions[id], state.titles)
  if (!window.confirm([`세션 ${picked.length}개를 종료할까요?`,
    picked.length > costly.length && `${picked.length - costly.length}개는 종료함에서 대화를 이어서 열 수 있습니다.`,
    costly.length && `종료하면 잃는 것이 있는 세션 ${costly.length}개:\n${costly.map(one => `· ${name(one.id)}\n   ${one.use.asks.map(why => reason(why, one.use.job)).join('\n   ')}`).join('\n')}`,
  ].filter(Boolean).join('\n\n'))) return
  let ended = 0, busy = 0, stopped = false
  for (const [at, {id, use}] of picked.entries()) {
    step(at + 1)
    let result = await api.kill(id, false)
    if (result.asks) {
      if (result.asks.some((why: string) => !use.asks.includes(why)) || (result.job || '') !== use.job) { busy++; continue }
      result = await api.kill(id, true)
    }
    if (!result.ok) { stopped = true; break }   // said why already; the rest would fail the same way
    ended++
    useStore.getState().removeSession(id)
  }
  useToasts.getState().push([`세션 ${ended}개를 종료했습니다.`, busy && `${busy}개는 그사이 다시 쓰기 시작해 그대로 두었습니다.`,
    stopped && `${picked.length - ended - busy}개는 종료하지 못했습니다.`].filter(Boolean).join(' '), 'info')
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
