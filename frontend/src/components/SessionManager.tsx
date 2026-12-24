import {useEffect, useState} from 'react'
import {api} from '../api'
import {endSession, reopenSession, type Ended, type Use} from '../endedSessions'
import {progressLine, useProgressShown} from '../sessionProgress'
import {completionKey, sessionLabel, useStore} from '../store'
import {useToasts} from '../toasts'
import type {Session} from '../types'
import {AgentIcon} from './AgentIcon'
import {UnusedSessions, ago, unused} from './UnusedSessions'

const labels: Record<string,string> = {working:'작업 중',waiting:'입력 대기',idle:'대기',running:'상태 확인 중',completed:'완료',stopped:'종료',disconnected:'연결 끊김'}
type Attached = {attached?:string[];skipped?:number;live?:number;ok?:boolean}
const AGENTS: Record<string,string> = {claude:'Claude',codex:'Codex',antigravity:'Antigravity'}
/** Every session on this computer, kept in the app: opening the manager or 새로고침
 *  attaches each tmux session the app doesn't show yet (started outside it, or
 *  marked ended while it still runs). 오래 안 쓴 세션 ends many at once, and 종료함
 *  holds the ended ones, whose agent's conversation can be opened again. */
export function SessionManager({onClose}:{onClose:()=>void}) {
  const state = useStore()
  const [filter,setFilter] = useState('shown')
  const shown=useProgressShown(s=>s.shown)
  const [query,setQuery] = useState('')
  const [loading,setLoading] = useState(false)
  const [result,setResult] = useState('')
  const [fresh,setFresh] = useState<string[]>([])
  const [busy,setBusy] = useState<string|null>(null)
  const [ended,setEnded] = useState<Ended[]|null>(null)
  const [use,setUse] = useState<Record<string,Use>|null>(null)
  const [days,setDays] = useState(7)
  const readUse=()=>api.sessionUse().then(data=>setUse(data.sessions||{})).catch(()=>setUse(now=>now||{}))
  useEffect(()=>{void readUse()},[state.connection])
  const live=Object.keys(state.sessions).join()
  // Again when a session ends or one is opened, here or on another device.
  useEffect(()=>{let here=true;void api.ended().then(data=>{if(here)setEnded(data.sessions||[])}).catch(()=>{if(here)setEnded([])});return()=>{here=false}},[live])
  const refresh = async () => {
    setLoading(true);setResult('')
    try {
      const data:Attached = await api.attachAll()
      if (data.ok === false) return
      const ids = data.attached || []
      setFresh(ids)
      setResult((ids.length ? `연결 안 된 세션 ${ids.length}개를 연결했습니다.` : `이 컴퓨터의 터미널 세션 ${data.live ?? 0}개가 모두 연결되어 있습니다.`)
        + (data.skipped ? ` 이름에 쓸 수 없는 문자가 있는 세션 ${data.skipped}개는 제외했습니다.` : ''))
    } finally {setLoading(false)}
  }
  useEffect(()=>{if(state.connection==='online')void refresh()},[])
  useEffect(()=>{const key=(e:KeyboardEvent)=>{if(e.key==='Escape')onClose()};window.addEventListener('keydown',key);return()=>window.removeEventListener('keydown',key)},[onClose])
  const sessions=Object.values(state.sessions)
  const hidden=(id:string)=>state.hiddenSessions.includes(completionKey(state.sessions[id]))
  const matches=(text:string)=>text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const found=(s:Session)=>matches(`${sessionLabel(s)} ${s.cwd} ${s.host} ${s.sessionName} ${s.process} ${s.cmd}`)
  const used=(s:Session)=>use?.[s.id]?.usedAt||s.lastActivityAt||s.createdAt
  const selected=sessions.filter(s=>filter==='hidden'?hidden(s.id):filter==='shown'&&!hidden(s.id)).filter(found).sort((a,b)=>used(b)-used(a))
  const open=(id:string)=>{state.setActive(id);state.acknowledgeCompletion(id);onClose()}
  const past=(ended||[]).filter(e=>matches(`${e.title} ${e.cwd} ${AGENTS[e.agent]||e.agent}`))
  const run=async(id:string,action:()=>Promise<unknown>)=>{if(busy)return;setBusy(id);try{await action()}catch{useToasts.getState().push('처리하지 못했습니다. 연결 상태를 확인해 주세요.')}finally{setBusy(null)}}
  return <div className="session-manager-backdrop" onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
    <section className="session-manager" role="dialog" aria-modal="true" aria-label="세션 관리">
      <div className="session-manager-head"><strong>세션 관리 · {sessions.length}개</strong><button className="btn btn-primary" disabled={loading||state.connection!=='online'} onClick={refresh}>{loading?'찾는 중…':'새로고침'}</button><button className="btn" onClick={onClose} aria-label="세션 관리 닫기">×</button></div>
      <p>숨긴 세션은 목록에서만 빠지고 계속 실행됩니다. 종료한 에이전트 세션은 종료함에서 대화를 이어서 열 수 있습니다. 새로고침하면 앱 밖에서 시작한 터미널도 찾아 연결합니다.</p>
      {result&&<p role="status">{result}</p>}
      {state.connection!=='online'&&<p role="status">서버 연결이 끊겼습니다. 표시된 상태는 마지막 수신 정보입니다.</p>}
      <input type="search" aria-label="세션 검색" placeholder="작업 이름·폴더·머신 검색" value={query} onChange={e=>setQuery(e.target.value)} />
      <div className="session-manager-filters">{[['shown','목록에 있는 세션',sessions.filter(s=>!hidden(s.id)).length],['hidden','숨긴 세션',sessions.filter(s=>hidden(s.id)).length],['unused','오래 안 쓴 세션',use?unused(use,days).filter(id=>state.sessions[id]).length:'…'],['ended','종료함',ended?.length??0]].map(([key,label,count])=><button className="btn" aria-pressed={filter===key} key={key} onClick={()=>setFilter(String(key))}>{label} {count}</button>)}</div>
      {filter==='unused'?use?<UnusedSessions use={use} days={days} setDays={setDays} matches={found} onOpen={open} onDone={()=>void readUse()}/>:<p>불러오는 중…</p>
      :<div className="session-manager-list">
      {selected.map(s=>{
        const status=state.effectiveState(s.id)||'running', name=sessionLabel(s), offline=status==='disconnected'
        return <article className="session-manager-row" key={s.id}>
          <div className="session-manager-detail"><strong><AgentIcon session={s}/>{name}</strong>{shown&&<span className="session-manager-progress">{progressLine(s,status,state.progress[s.id])}</span>}<span>{s.hostLabel||s.host} · {s.sessionName}</span><span className="session-manager-path">{s.cwd}</span><small>{s.process||s.cmd||'프로세스 확인 중'} · {labels[status]||status}{hidden(s.id)?' · 숨김':''}{fresh.includes(s.id)?' · 방금 연결':''}</small>{use?.[s.id]&&<small title={new Date(use[s.id].usedAt*1000).toLocaleString('ko-KR')}>마지막 사용: {ago(use[s.id].usedAt)}</small>}</div>
          <div className="session-manager-actions">
            <button className="btn" onClick={()=>open(s.id)}>열기</button>
            <button className="btn" onClick={()=>state.setSessionHidden(s.id,!hidden(s.id))}>{hidden(s.id)?'다시 보이기':'숨기기'}</button>
            {s.status==='running'
              ?<button className="btn" disabled={!!busy||offline} onClick={()=>void run(s.id,()=>endSession(s.id))}>{busy===s.id?'처리 중…':'종료'}</button>
              :<button className="btn" disabled={!!busy||offline} onClick={()=>void run(s.id,async()=>{
                const result=await api.remove(s.id)
                // Another computer answers over the WebSocket.
                if(result.ok!==false&&s.host==='local')useStore.getState().removeSession(s.id)
              })}>{busy===s.id?'처리 중…':'목록에서 지우기'}</button>}
          </div>
        </article>
      })}
      {filter==='ended'&&past.map(e=><article className="session-manager-row" key={e.id}>
        <div className="session-manager-detail"><strong>{e.title}</strong><span className="session-manager-path">{e.cwd}</span><small>{AGENTS[e.agent]||e.agent} · {new Date(e.endedAt*1000).toLocaleString('ko-KR')}에 종료{e.until?` · ${new Date(e.until*1000).toLocaleDateString('ko-KR')}쯤까지 이어서 열 수 있음 (Claude의 대화 보관 기간)`:''}</small></div>
        <div className="session-manager-actions"><button className="btn" disabled={!!busy||state.connection!=='online'} onClick={()=>void run(e.id,async()=>{if(await reopenSession(e.id))onClose()})}>{busy===e.id?'여는 중…':'이어서 열기'}</button></div>
      </article>)}
      {filter==='ended'?!past.length&&<p>{ended?query?'일치하는 세션이 없습니다.':'아직 종료한 세션이 없습니다. 일반 터미널은 여기에 남지 않습니다.':'불러오는 중…'}</p>
        :!selected.length&&<p>해당 세션이 없습니다.</p>}
      </div>}
    </section>
  </div>
}
