import {useState} from 'react'
import {endSessions, type Use} from '../endedSessions'
import {progressLine, useProgressShown} from '../sessionProgress'
import {completionKey, sessionLabel, useStore} from '../store'
import type {Session} from '../types'
import {AgentIcon} from './AgentIcon'

const DAY = 86400
const COST: Record<string, string> = {working: '작업 중', waiting: '답을 기다리는 중', terminal: '일반 터미널 · 되살릴 수 없음', lost: '대화 기록 없음 · 되살릴 수 없음'}
export const SPANS = [[7, '1주'], [14, '2주'], [30, '한 달']] as const
export const ago = (at: number, now = Date.now() / 1000) => {
  const days = Math.floor((now - at) / DAY)
  return days < 1 ? '오늘' : days < 14 ? `${days}일 전` : days < 60 ? `${Math.floor(days / 7)}주 전` : `${Math.floor(days / 30)}달 전`
}
export const unused = (use: Record<string, Use>, days: number) =>
  Object.keys(use).filter(id => Date.now() / 1000 - use[id].usedAt > days * DAY)

/** The sessions nobody has talked to for a while, by workspace, to end together.
 *  Those whose conversation opens again are picked beforehand; one that would lose
 *  something says what, and is the reader's to pick. */
export function UnusedSessions({use, days, setDays, matches, onOpen, onDone}: {
  use: Record<string, Use>; days: number; setDays: (days: number) => void
  matches: (session: Session) => boolean; onOpen: (id: string) => void; onDone: () => void
}) {
  const sessions = useStore(s => s.sessions), hidden = useStore(s => s.hiddenSessions)
  const progress = useStore(s => s.progress), shown = useProgressShown(s => s.shown)
  const offline = useStore(s => s.connection !== 'online')
  const [chosen, setChosen] = useState<Record<string, boolean>>({}), [step, setStep] = useState(0)
  const rows = unused(use, days).filter(id => sessions[id] && matches(sessions[id])).sort((a, b) => use[a].usedAt - use[b].usedAt)
  const picked = (id: string) => chosen[id] ?? !use[id].asks.length
  const pick = (ids: string[], on: boolean) => setChosen(now => ({...now, ...Object.fromEntries(ids.map(id => [id, on]))}))
  const groups = new Map<string, string[]>()
  for (const id of rows) groups.set(sessions[id].cwd, [...groups.get(sessions[id].cwd) || [], id])
  const going = rows.filter(picked)
  const all = (ids: string[], label: string) => <input type="checkbox" aria-label={label} disabled={!!step} checked={ids.every(picked)}
    ref={box => { if (box) box.indeterminate = ids.some(picked) && !ids.every(picked) }} onChange={event => pick(ids, event.target.checked)} />
  const end = async () => {
    try { await endSessions(going.map(id => ({id, use: use[id]})), setStep) } finally { setStep(0); onDone() }
  }
  return <>
    <div className="unused-bar">
      <span>마지막으로 대화한 지</span>
      <span className="unused-spans">{SPANS.map(([value, label]) => <button className="btn" key={value} disabled={!!step} aria-pressed={days === value} onClick={() => setDays(value)}>{label}</button>)}</span>
      <span>넘은 세션</span>
      <button className="btn btn-primary unused-end" disabled={offline || !!step || !going.length} onClick={() => void end()}>{step ? `종료 중 ${step}/${going.length}` : `고른 ${going.length}개 종료`}</button>
    </div>
    <p>종료해도 종료함에서 대화를 이어서 열 수 있는 세션만 미리 골라 두었습니다.</p>
    <div className="session-manager-list">
      {[...groups].map(([cwd, ids]) => <section className="unused-group" key={cwd}>
        <label className="unused-workspace" title={cwd}>{all(ids, `${cwd} 모두 고르기`)}<strong>{cwd.split('/').filter(Boolean).pop() || cwd}</strong><small>{ids.length}개</small></label>
        {ids.map(id => {
          const session = sessions[id], {usedAt, asks, job} = use[id], name = sessionLabel(session)
          return <div className="unused-row" key={id}>
            <label>
              <input type="checkbox" disabled={!!step} checked={picked(id)} onChange={event => pick([id], event.target.checked)} />
              <span className="unused-name"><span><AgentIcon session={session} />{name}</span>
                {shown && <small>{progressLine(session, 'idle', progress[id])}</small>}
                {!!asks.length && <small className="unused-cost">{asks.map(why => why === 'job' ? `뒤에서 실행 중: ${job}` : COST[why] || why).join(' · ')}</small>}</span>
            </label>
            {hidden.includes(completionKey(session)) && <small>숨김</small>}
            <small title={new Date(usedAt * 1000).toLocaleString('ko-KR')}>{ago(usedAt)}</small>
            <button className="btn" disabled={!!step} onClick={() => onOpen(id)}>열기</button>
          </div>
        })}
      </section>)}
      {!rows.length && <p>해당 세션이 없습니다.</p>}
    </div>
  </>
}
