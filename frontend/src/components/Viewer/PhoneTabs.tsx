import {useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject} from 'react'
import {progressLine, useProgressShown} from '../../sessionProgress'
import {useStore, type ViewerTab} from '../../store'
import {CutName} from '../FileName'
import {SessionMenuButton} from '../SessionMenu'
import {SessionStatusBadge} from '../SessionStatusBadge'
import {ClosedFiles, closable} from '../Sidebar/OpenFiles'
import {Slide, afterPaint, letGo} from '../Slide'
import {WorkbenchIcon} from '../WorkbenchIcon'
import {isFile, useTabLook} from './tabLook'

// A phone's row has room for one tab or two, so it says which one is open and
// goes to the others: back to the one before (a file and the conversation that
// named it), to its neighbours with a swipe, to any from the list below.

const MANY = 8   // tabs, before the list is worth searching
const START = 10
/** The tabs of each workspace in the order they were last in view on this device. */
const seen = new Map<string, string[]>()

/** The tab to go back to: the one last in view, or a file's conversation when none was. */
export function before(tabs: ViewerTab[], activeId: string | null, recent: string[]) {
  const id = recent.find(id => id !== activeId && tabs.some(tab => tab.id === id))
  const active = tabs.find(tab => tab.id === activeId)
  return tabs.find(tab => tab.id === id) || (active && isFile(active) ? tabs.find(tab => !isFile(tab)) : undefined)
}

/** The rows under one that goes move up to their place instead of standing there at once. */
function useMovingRows(list: RefObject<HTMLElement | null>, ids: string) {
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const now = new Map<string, number>(), still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    for (const row of list.current?.querySelectorAll<HTMLElement>('[data-row]') || []) {
      const id = row.dataset.row!, top = row.offsetTop, was = tops.current.get(id)
      now.set(id, top)
      if (!still && was !== undefined && was !== top) row.animate?.([{transform: `translateY(${was - top}px)`}, {transform: 'none'}], {duration: 180, easing: 'ease-out'})
    }
    tops.current = now
  }, [list, ids])
}

interface Props {
  workspaceKey: string; tabs: ViewerTab[]; activeId: string | null
  onSelect: (id: string) => void; onClose: (id: string) => void; actions: ReactNode
}

export function PhoneTabs({workspaceKey, tabs, activeId, onSelect, onClose, actions}: Props) {
  const {title, activity, tip, icon} = useTabLook()
  const [open, setOpen] = useState(false)
  const order = [...tabs.filter(tab => !isFile(tab)), ...tabs.filter(isFile)], active = order.find(tab => tab.id === activeId)
  const recent = [...new Set([...(activeId ? [activeId] : []), ...(seen.get(workspaceKey) || [])])]
  useEffect(() => { seen.set(workspaceKey, recent.slice(0, 50)) }, [workspaceKey, activeId])
  const back = before(tabs, activeId, recent)

  // The name follows the finger, and the next one comes in from where it went.
  const name = useRef<HTMLSpanElement>(null), came = useRef(''), swiped = useRef(false)
  const swipe = useRef<{x: number; y: number; at: number; by: number; on: boolean} | null>(null)
  const go = (id: string, from: 'left' | 'right') => { came.current = `from-${from}`; onSelect(id) }
  const beside = (by: number) => order[order.findIndex(tab => tab.id === activeId) + (by < 0 ? 1 : -1)]
  const still = () => { if (name.current) name.current.style.cssText = ''; swipe.current = null }
  const down = (event: PointerEvent) => {
    swiped.current = false
    if (event.pointerType !== 'mouse') swipe.current = {x: event.clientX, y: event.clientY, at: event.timeStamp, by: 0, on: false}
  }
  const move = (event: PointerEvent) => {
    const now = swipe.current
    if (!now) return
    now.by = event.clientX - now.x
    if (!now.on) {
      if (Math.abs(now.by) < START) return
      now.on = swiped.current = true
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }
    const by = beside(now.by) ? now.by * .6 : now.by * .15   // nothing on that side: it gives a little
    if (name.current) name.current.style.cssText = `transition:none;transform:translateX(${by}px);opacity:${Math.max(.3, 1 - Math.abs(by) / 160)}`
  }
  const up = (event: PointerEvent) => {
    const now = swipe.current, next = now?.on && beside(now.by)
    still()
    if (now && next && letGo(Math.abs(now.by), 160, event.timeStamp - now.at)) go(next.id, now.by < 0 ? 'right' : 'left')
  }
  // Closing the file in view goes back to where it was opened from, not to its neighbour.
  const close = (id: string) => { if (id === activeId && back) onSelect(back.id); onClose(id) }

  return <div className="vtab-bar phone-tabs">
    {back && <button className="phone-tab-back" onClick={() => go(back.id, 'left')} data-warm-session={back.sessionId} data-tip={tip(back, activity(back)?.label || '')} aria-label={`${title(back)} 탭으로 돌아가기`}>
      <WorkbenchIcon name="chevron-left" />{icon(back)}</button>}
    <button className="phone-tab-name" aria-haspopup="dialog" aria-expanded={open} aria-label={`${active ? title(active) : '탭'}, 전체 탭 ${tabs.length}개`} data-tip={active && tip(active, activity(active)?.label || '')}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={still}
      onClick={() => { if (swiped.current) swiped.current = false; else setOpen(true) }}>
      <span ref={name} key={activeId} className={`phone-tab-label ${came.current}`}>
        {active && <>{icon(active)}<span className="vtab-name">{isFile(active) ? <CutName name={title(active)} /> : title(active)}</span>
          {active.dirty && <span className="vtab-dirty" aria-label="수정 중">●</span>}</>}
      </span>
      <span className="phone-tab-count">{tabs.length}<WorkbenchIcon name="chevron-down" /></span>
    </button>
    {active?.sessionId && <SessionMenuButton id={active.sessionId} name={title(active)} />}
    {actions}
    <Slide open={open} from="bottom" label="열린 탭" className="tab-sheet" onClose={() => setOpen(false)}>
      <TabSheet tabs={tabs} order={order} activeId={activeId} actions={actions} onClose={close} onDone={() => setOpen(false)}
        // The list is on its way out before the page draws what was picked.
        onPick={id => { setOpen(false); if (id !== activeId) { came.current = ''; afterPaint(() => onSelect(id)) } }} />
    </Slide>
  </div>
}

function TabSheet({tabs, order, activeId, actions, onPick, onClose, onDone}: {
  tabs: ViewerTab[]; order: ViewerTab[]; activeId: string | null; actions: ReactNode
  onPick: (id: string) => void; onClose: (id: string) => void; onDone: () => void
}) {
  const {title, detail, place, activity, tip, icon} = useTabLook()
  const sessions = useStore(s => s.sessions), progress = useStore(s => s.progress), effectiveState = useStore(s => s.effectiveState), told = useProgressShown(s => s.shown)
  const [query, setQuery] = useState(''), list = useRef<HTMLDivElement>(null)
  const wanted = order.filter(tab => `${title(tab)} ${detail(tab)}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
  const files = wanted.filter(isFile), talks = wanted.filter(tab => !isFile(tab)), rest = closable(tabs, activeId, [])
  useMovingRows(list, wanted.map(tab => tab.id).join('\0'))
  // It keeps the height it opened with, so the next × comes under the finger, and starts where the open tab is.
  useLayoutEffect(() => {
    const el = list.current!, at = el.querySelector<HTMLElement>('[aria-current=true]')
    el.style.minHeight = `min(${el.offsetHeight}px, calc(var(--vvh, 100dvh) * .86 - 150px))`   // less once a keyboard is up
    if (at) el.scrollTop = at.offsetTop - el.clientHeight / 2
  }, [])
  const row = (tab: ViewerTab) => {
    const status = activity(tab), session = tab.sessionId ? sessions[tab.sessionId] : undefined
    const line = isFile(tab) ? place(tab) : session && told ? progressLine(session, effectiveState(session.id), progress[session.id]) : ''
    return <div key={tab.id} data-row={tab.id} className={`tab-sheet-row${tab.id === activeId ? ' selected' : ''}`}>
      <button className="tab-sheet-pick" aria-current={tab.id === activeId || undefined} data-tip={tip(tab, status?.label || '')} data-warm-session={tab.sessionId} onClick={() => onPick(tab.id)}>
        {icon(tab)}
        <span className="tab-sheet-text"><span className="tab-sheet-name"><CutName name={title(tab)} />{tab.dirty && <span className="vtab-dirty">● 수정 중</span>}</span>{line && <small>{line}</small>}</span>
        {status && <SessionStatusBadge status={status} />}
      </button>
      {isFile(tab) && tab.id === activeId && actions}
      {isFile(tab) ? <button className="tab-sheet-close" aria-label={`${title(tab)} 탭 닫기`} onClick={() => onClose(tab.id)}><WorkbenchIcon name="close" /></button>
        : tab.sessionId && <SessionMenuButton id={tab.sessionId} name={title(tab)} />}
    </div>
  }
  return <>
    <div className="slide-grab"><span className="slide-handle" /><strong>열린 탭 <span>{tabs.length}</span></strong>
      <button aria-label="탭 목록 닫기" onClick={onDone}><WorkbenchIcon name="close" /></button></div>
    {order.length > MANY && <input className="workspace-tabs-search" type="search" aria-label="탭 검색" placeholder="탭 이름 또는 경로 검색" value={query} onChange={event => setQuery(event.target.value)} />}
    <div ref={list} className="tab-sheet-list">
      {talks.length > 0 && <h3>세션 <span>{talks.length}</span></h3>}{talks.map(row)}
      {files.length > 0 && <h3>파일 <span>{files.length}</span>{!query && rest.length > 0 && <button className="btn btn-xs" onClick={() => rest.forEach(tab => onClose(tab.id))}>안 보는 {rest.length}개 닫기</button>}</h3>}{files.map(row)}
      {!wanted.length && <p className="workspace-tabs-empty">일치하는 탭이 없습니다.</p>}
      {!query && <ClosedFiles onPick={onDone} />}
    </div>
  </>
}
