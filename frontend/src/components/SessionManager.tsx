import {useEffect, useState} from 'react'
import {api} from '../api'
import {completionKey, sessionLabel, useStore} from '../store'
import {useToasts} from '../toasts'
import {AgentIcon} from './AgentIcon'

const labels: Record<string,string> = {working:'작업 중',waiting:'입력 대기',idle:'대기',running:'상태 확인 중',completed:'완료',stopped:'종료',disconnected:'연결 끊김'}
type Attached = {attached?:string[];skipped?:number;live?:number;ok?:boolean}
/** Every session on this computer, kept in the app: opening the manager or 새로고침
 *  attaches each tmux session the app doesn't show yet (started outside it, or
 *  marked ended while it still runs). */
export function SessionManager({onClose}:{onClose:()=>void}) {
  const state = useStore()
  const [filter,setFilter] = useState('all')
  const [query,setQuery] = useState('')
  const [loading,setLoading] = useState(false)
  const [result,setResult] = useState('')
  const [fresh,setFresh] = useState<string[]>([])
  const [busy,setBusy] = useState<string|null>(null)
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
  const selected=sessions.filter(s=>filter==='hidden'?hidden(s.id):filter==='all'||(!hidden(s.id)&&(filter==='running'?s.status==='running':s.status!=='running')))
    .filter(s=>matches(`${sessionLabel(s,state.titles)} ${s.cwd} ${s.host} ${s.sessionName} ${s.process} ${s.cmd}`))
    .sort((a,b)=>(b.lastActivityAt||b.createdAt)-(a.lastActivityAt||a.createdAt))
  const run=async(id:string,action:()=>Promise<unknown>)=>{if(busy)return;setBusy(id);try{await action()}catch{useToasts.getState().push('처리하지 못했습니다. 연결 상태를 확인해 주세요.')}finally{setBusy(null)}}
  return <div className="session-manager-backdrop" onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
    <section className="session-manager" role="dialog" aria-modal="true" aria-label="세션 관리">
      <div className="session-manager-head"><strong>세션 관리 · {sessions.length}개</strong><button className="btn btn-primary" disabled={loading||state.connection!=='online'} onClick={refresh}>{loading?'찾는 중…':'새로고침'}</button><button className="btn" onClick={onClose} aria-label="세션 관리 닫기">×</button></div>
      <p>새로고침하면 이 컴퓨터에서 실행 중인데 앱에 보이지 않는 터미널 세션을 찾아 모두 연결합니다. 숨김은 모든 기기의 세션 목록에 함께 반영됩니다.</p>
      {result&&<p role="status">{result}</p>}
      {state.connection!=='online'&&<p role="status">서버 연결이 끊겼습니다. 표시된 상태는 마지막 수신 정보입니다.</p>}
      <input type="search" aria-label="세션 검색" placeholder="작업 이름·폴더·머신 검색" value={query} onChange={e=>setQuery(e.target.value)} />
      <div className="session-manager-filters">{[['all','전체'],['running','실행 중'],['ended','종료됨'],['hidden','숨김']].map(([key,label])=><button className="btn" aria-pressed={filter===key} key={key} onClick={()=>setFilter(key)}>{label}</button>)}</div>
      <div className="session-manager-list">
      {selected.map(s=>{
        const status=state.effectiveState(s.id)||'running', name=sessionLabel(s,state.titles), offline=status==='disconnected'
        return <article className="session-manager-row" key={s.id}>
          <div className="session-manager-detail"><strong><AgentIcon session={s}/>{name}</strong><span>{s.hostLabel||s.host} · {s.sessionName}</span><span className="session-manager-path">{s.cwd}</span><small>{s.process||s.cmd||'프로세스 확인 중'} · {labels[status]||status}{hidden(s.id)?' · 숨김':''}{fresh.includes(s.id)?' · 방금 연결':''}</small><small>마지막 출력 변화: {s.lastActivityAt?new Date(s.lastActivityAt*1000).toLocaleString('ko-KR'):'아직 관측 없음'}</small></div>
          <div className="session-manager-actions">
            <button className="btn" onClick={()=>{state.setActive(s.id);state.acknowledgeCompletion(s.id);onClose()}}>열기</button>
            <button className="btn" onClick={()=>state.setSessionHidden(s.id,!hidden(s.id))}>{hidden(s.id)?'숨김 해제':'숨김'}</button>
            <button className="btn" disabled={!!busy||offline} onClick={()=>{
              const live=s.status==='running'
              if(!window.confirm(live?`“${name}” 세션을 종료할까요?\n${s.host}: ${s.cwd}\n실행 중인 작업이 중단됩니다.`:`“${name}”의 종료 기록을 제거할까요?\n${s.host}: ${s.cwd}\n파일은 유지됩니다.`))return
              void run(s.id,async()=>{
                const result=live?await api.kill(s.id):await api.remove(s.id)
                if(result.ok===false)return
                // Remote actions are acknowledged by the host over WebSocket.
                if(s.host==='local') {
                  if(live)useStore.getState().handleMessage({type:'status',id:s.id,status:'stopped'})
                  else useStore.getState().removeSession(s.id)
                }
              })
            }}>{busy===s.id?'처리 중…':s.status==='running'?'종료':'기록 제거'}</button>
          </div>
        </article>
      })}
      {!selected.length&&<p>해당 세션이 없습니다.</p>}
      </div>
    </section>
  </div>
}
