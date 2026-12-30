import { KindMark } from '../KindMark'
import { CutName, FileName } from '../FileName'
import { kindOfTab } from '../../fileKinds'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStore, sessionLabel, type ViewerTab } from '../../store'
import { AgentIcon } from '../AgentIcon'
import { WorkbenchIcon } from '../WorkbenchIcon'
import { SessionStatusBadge } from '../SessionStatusBadge'
import { SessionMenuButton, sessionMenuAt } from '../SessionMenu'
import { sessionStatus } from '../../sessionStatus'
import { sessionTip, useProgressShown } from '../../sessionProgress'
import { fromWorkspace } from '../Terminal/fileNames'
import { ClosedFiles, closable } from '../Sidebar/OpenFiles'
import { useInView } from './inView'

const isFile = (tab: ViewerTab) => tab.type !== 'terminal'
/** Under this much room per file tab (px), only the open one shows its ×. */
const CROWDED = 150
const kinds: Record<ViewerTab['type'], string> = {terminal:'터미널',pdf:'PDF',notebook:'노트북',markdown:'문서',code:'코드',latex:'LaTeX',image:'이미지',diff:'변경사항',file:'파일'}

interface Props {
  tabs: ViewerTab[]
  paneIds: string[]
  activeId: string | null
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onDrop: (id: string, target: string, after: boolean) => void
  actions: ReactNode
}

export function WorkspaceTabs({tabs, paneIds, activeId, onSelect, onClose, onDrop, actions}: Props) {
  const sessions = useStore(s => s.sessions)
  const progress = useStore(s => s.progress), progressShown = useProgressShown(s => s.shown)
  const connection = useStore(s => s.connection)
  const effectiveState = useStore(s => s.effectiveState)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [dragTarget, setDragTarget] = useState<string|null>(null)
  const [crowded, setCrowded] = useState(false)
  const [position, setPosition] = useState({top:0,left:0,width:360})
  const list = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const paneTabs = paneIds.map(id => tabs.find(t => t.id === id)).filter((t):t is ViewerTab => !!t)
  // Sessions stand first, in a group of their own that doesn't scroll away and has
  // no ×: among file tabs one was closed by mistake. What can be done with one is in
  // its menu, in words. Files share the rest, narrowing before they scroll.
  const sessionTabs = paneTabs.filter(t => !isFile(t)), fileTabs = paneTabs.filter(isFile)
  const shown = [...sessionTabs, ...fileTabs]
  const title = (tab: ViewerTab) => tab.type === 'terminal' && tab.sessionId && sessions[tab.sessionId] ? sessionLabel(sessions[tab.sessionId]) : tab.name
  const detail = (tab: ViewerTab) => tab.type === 'terminal' && tab.sessionId ? sessions[tab.sessionId]?.sessionName || '터미널 세션' : tab.path
  // In the list the name stands whole, so its line below says only the folder, from the workspace.
  const cwd = useStore(s => s.workspaceCwd)
  const place = (tab: ViewerTab) => isFile(tab) ? fromWorkspace(tab.path, cwd || '').split('/').slice(0, -1).join('/') : detail(tab)
  const activity = (tab: ViewerTab) => tab.type==='terminal' && tab.sessionId
    ? sessionStatus(sessions[tab.sessionId], connection==='online'?effectiveState(tab.sessionId):'disconnected') : null
  const tip = (tab: ViewerTab, state: string) => tab.sessionId && sessions[tab.sessionId]
    ? sessionTip(sessions[tab.sessionId], effectiveState(tab.sessionId), progress[tab.sessionId], state, progressShown) : `${title(tab)}\n${detail(tab)}`
  const icon = (tab: ViewerTab) => tab.type === 'terminal'
    ? <><AgentIcon session={sessions[tab.sessionId || '']}/><span className="tab-terminal-fallback" aria-hidden="true"><WorkbenchIcon name="terminal" /></span></>
    : <KindMark kind={kindOfTab(tab)}/>
  const closeMenu = () => { setOpen(false); trigger.current?.focus() }
  const measure = () => {
    const el=strip.current
    if(!el)return
    // Narrowed tabs keep the × for the open one only, and the rest give its room to their names.
    // Counted from the room each has, not from their widths, which the × itself changes.
    setCrowded(el.clientWidth>0&&fileTabs.length>0&&el.clientWidth/fileTabs.length<CROWDED)
  }
  const reveal = (id: string) => {
    const item=Array.from(list.current?.querySelectorAll<HTMLElement>('[role=tab]')||[]).find(tab=>tab.dataset.tabId===id), el=item?.parentElement
    if(!el||!item)return
    const a=el.getBoundingClientRect(), b=item.getBoundingClientRect()
    if(b.left<a.left)el.scrollLeft-=a.left-b.left
    else if(b.right>a.right)el.scrollLeft+=b.right-a.right
    measure()
  }
  useLayoutEffect(() => { if(activeId)reveal(activeId); measure() },[activeId,paneIds.join('\0'),fileTabs.length])
  useEffect(() => {
    const el=strip.current
    if(!el)return
    const observer=new ResizeObserver(()=>{if(activeId)reveal(activeId);measure()})
    observer.observe(el)
    return()=>observer.disconnect()
  },[activeId,fileTabs.length])
  useEffect(() => {
    if(!open)return
    setQuery('');setFilter('all')
    const place=()=>{
      const rect=trigger.current?.getBoundingClientRect()
      if(!rect)return
      const width=Math.min(480,window.innerWidth-16)
      setPosition({top:rect.bottom+6,left:Math.max(8,Math.min(rect.right-width,window.innerWidth-width-8)),width})
    }
    place();input.current?.focus()
    const outside=(event:PointerEvent)=>{const at=event.target as Element;if(!popup.current?.contains(at)&&!trigger.current?.contains(at)&&!at.closest?.('.session-menu'))setOpen(false)}
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenu()}}
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',escape,true)
    window.addEventListener('resize',place)
    return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape,true);window.removeEventListener('resize',place)}
  },[open])
  const filtered=tabs.filter(t=>(filter==='all'||filter==='terminal'&&t.type==='terminal'||filter==='file'&&isFile(t))&&`${title(t)} ${detail(t)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const savedFiles=closable(tabs,activeId,useInView(s=>s.ids))

  const tabOf = (t: ViewerTab) => {
    const status=activity(t), session=!isFile(t)
    return <div key={t.id} data-tab-id={t.id} className={`vtab ${session?'vtab-session':''} ${t.id===activeId?'active':''} ${dragTarget===t.id?'tab-drop-target':''}`}
      role="tab" aria-selected={t.id===activeId} aria-label={`${title(t)}${status?` · ${status.label}`:''}${t.dirty?' · 수정 중':''}`} tabIndex={t.id===activeId?0:-1} draggable
      data-tip={tip(t,status?.label||'')} data-warm-session={t.sessionId} onClick={()=>onSelect(t.id)}
      onContextMenu={session&&t.sessionId?sessionMenuAt(t.sessionId):undefined}
      // The wheel button closes a file, as in a browser, never a session.
      onMouseDown={e=>{if(e.button===1)e.preventDefault()}}
      onAuxClick={e=>{if(e.button===1&&!session){e.preventDefault();onClose(t.id)}}}
      onKeyDown={e=>{
        if((e.target as HTMLElement).closest('button'))return
        if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelect(t.id)}
        const index=shown.findIndex(tab=>tab.id===t.id)
        const next=e.key==='ArrowRight'?(index+1)%shown.length:e.key==='ArrowLeft'?(index+shown.length-1)%shown.length:e.key==='Home'?0:e.key==='End'?shown.length-1:-1
        if(next>=0){e.preventDefault();onSelect(shown[next].id);list.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus()}
      }}
      onDragStart={e=>{document.body.classList.add('dragging-viewer-tab');e.dataTransfer.setData('application/agentboard-tab',t.id);e.dataTransfer.effectAllowed='move'}}
      onDragOver={e=>{if(e.dataTransfer.types.includes('application/agentboard-tab')){e.preventDefault();setDragTarget(t.id)}}}
      onDragLeave={()=>setDragTarget(null)}
      onDragEnd={()=>{document.body.classList.remove('dragging-viewer-tab');setDragTarget(null)}}
      onDrop={e=>{document.body.classList.remove('dragging-viewer-tab');e.preventDefault();e.stopPropagation();const id=e.dataTransfer.getData('application/agentboard-tab');const rect=e.currentTarget.getBoundingClientRect();if(id)onDrop(id,t.id,e.clientX>rect.left+rect.width/2);setDragTarget(null)}}>
      {icon(t)}<span className="vtab-name">{session?title(t):<CutName name={title(t)}/>}</span>
      {status&&<SessionStatusBadge status={status} />}
      {t.dirty&&<span className="vtab-dirty" title="저장하지 않은 변경" aria-label="수정 중">●</span>}
      {session&&t.sessionId&&t.id===activeId&&<SessionMenuButton id={t.sessionId} name={title(t)}/>}
      {!session&&<button type="button" className="vtab-close vtab-x" aria-label={`${title(t)} 탭 닫기`} title="탭 닫기" onClick={e=>{e.stopPropagation();onClose(t.id)}}><WorkbenchIcon name="close" /></button>}
    </div>
  }

  return <div className="vtab-bar">
    <div ref={list} className="vtab-tabs" role="tablist" aria-label="작업 탭">
      {sessionTabs.length>0&&<div className={`vtab-sessions ${fileTabs.length?'with-files':''}`}>{sessionTabs.map(tabOf)}</div>}
      <div className="vtab-scroll-region">
        <div ref={strip} className={`vtab-scroll ${crowded?'crowded':''}`}
          onWheel={e=>{const el=strip.current;if(el&&el.scrollWidth>el.clientWidth&&Math.abs(e.deltaY)>Math.abs(e.deltaX)){el.scrollLeft+=e.deltaY}}}>
          {fileTabs.map(tabOf)}
        </div>
      </div>
    </div>
    <button ref={trigger} className={`workspace-tabs-toggle ${open?'active':''}`} onClick={()=>setOpen(!open)} aria-expanded={open} aria-haspopup="dialog" title="전체 탭 검색 및 관리" aria-label={`전체 탭 목록 ${tabs.length}개`}><WorkbenchIcon name="tabs" /><span>{tabs.length}</span></button>
    {actions}
    {open&&createPortal(<div ref={popup} className="workspace-tabs-popup" role="dialog" aria-label="워크스페이스 탭 관리" style={{...position,maxHeight:`calc(100dvh - ${position.top+12}px)`}}>
      <div className="workspace-tabs-heading"><strong>열린 탭 <span>{tabs.length}</span></strong><button onClick={closeMenu} aria-label="탭 목록 닫기"><WorkbenchIcon name="close" /></button></div>
      <input ref={input} className="workspace-tabs-search" aria-label="탭 검색" placeholder="탭 이름 또는 경로 검색" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&filtered.length){onSelect(filtered[0].id);setOpen(false)}}}/>
      <div className="workspace-tabs-filters" aria-label="탭 종류">
        {[['all','전체'],['terminal','터미널'],['file','파일']].map(([id,label])=><button key={id} aria-pressed={filter===id} onClick={()=>setFilter(id)}>{label} <span>{tabs.filter(t=>id==='all'||id==='terminal'&&t.type==='terminal'||id==='file'&&isFile(t)).length}</span></button>)}
      </div>
      <div className="workspace-tabs-list">
        {filtered.map(t=>{const status=activity(t);return <div key={t.id} className={`workspace-tab-row ${t.id===activeId?'selected':''}`}>
          <button className="workspace-tab-select" data-tip={tip(t,activity(t)?.label||'')} onClick={()=>{onSelect(t.id);setOpen(false)}} aria-current={t.id===activeId?'true':undefined}>
            {icon(t)}<span className="workspace-tab-label"><span className={isFile(t)?'name-line':undefined}>{isFile(t)?<FileName name={title(t)}/>:title(t)}{t.dirty&&<span className="vtab-dirty"> ● 수정 중</span>}</span><small>{[kinds[t.type],place(t)].filter(Boolean).join(' · ')}</small></span>
            {status&&<SessionStatusBadge status={status} />}
            {t.id===activeId&&<span className="tab-selected-label">선택됨</span>}
          </button>
          {isFile(t)
            ? <button className="workspace-tab-dismiss" onClick={()=>onClose(t.id)} aria-label={`${title(t)} 탭 닫기`} title="탭 닫기"><WorkbenchIcon name="close" /></button>
            // Never a file's ×: a session's menu says in words what each thing does to it.
            : t.sessionId&&<SessionMenuButton id={t.sessionId} name={title(t)}/>}
        </div>})}
        {!filtered.length&&<p className="workspace-tabs-empty">일치하는 탭이 없습니다.</p>}
        {filter!=='terminal'&&!query&&<ClosedFiles onPick={()=>setOpen(false)}/>}
      </div>
      <div className="workspace-tabs-footer">
        <button disabled={!savedFiles.length} onClick={()=>savedFiles.forEach(t=>onClose(t.id))}>안 보는 파일 닫기 <span>{savedFiles.length}</span></button>
        <small>화면에 보이는 파일·수정 중인 파일·세션은 남습니다.</small>
      </div>
    </div>,document.body)}
  </div>
}
