import { KindMark } from '../KindMark'
import { kindOfTab } from '../../fileKinds'
import {WorkspaceTabs} from './WorkspaceTabs'
import {PhoneTabs} from './PhoneTabs'
import {MemoChatButton} from './memoChat'
import { memo, useState, useRef, useCallback, useDeferredValue, useEffect, useMemo, useLayoutEffect, Fragment } from 'react'
import { isEditableFile, readTab, useStore, viewerKey, type ViewerTab } from '../../store'
import { useToasts } from '../../toasts'
import { notifyActive } from '../../ws'
import { api } from '../../api'
import { FileContent, type Memo, type SelectionInfo } from './FileContent'
import { diffKinds } from './diffLines'
import { PdfViewer } from '../PdfViewer'
import { WorkbenchIcon } from '../WorkbenchIcon'
import { ErrorBoundary } from '../ErrorBoundary'
import { DocSurface, showLineOf } from './DocSurface'
import { FileView } from './FileView'
import { OFFICE, OpenNamed, extOf, openPath } from './openFile'
import { documentDirty } from '../../documentFlush'
import { useFileChanges } from './docSync'
import { TerminalPane } from '../Terminal/TerminalPane'
import { InputCard } from '../Terminal/InputCard'
import { onBeside, useInView } from './inView'
import { besidePane, leaves, mapTree, moveTab, newLeaf, readLayout, saveLayout, syncTree, type PaneNode, type TreeNode, type DropZone } from './layout'
import { NotebookView } from './NotebookView'
import { useNotebooks } from './notebookRuntime'
import { isAgentSession } from '../../sessionStatus'
import { readPagesAhead } from '../Terminal/conversationPages'
import { downloadFile, downloadText } from '../../transfers'

const EMPTY_TABS: ViewerTab[] = []

export function ViewerPane() {
  const tabs = useStore(s => s._viewerState[viewerKey(s)]?.tabs || EMPTY_TABS)
  const activeTabId = useStore(s => s._viewerState[viewerKey(s)]?.activeTabId || null)
  const key = useStore(viewerKey)
  const ready = useStore(s => s._restoredWorkspaces[viewerKey(s)])
  if (!ready) return <div className="viewer-empty">작업 화면 복원 중…</div>
  return <WorkspaceViewer key={key} workspaceKey={key} tabs={tabs} activeTabId={activeTabId} />
}

function WorkspaceViewer({workspaceKey, tabs, activeTabId}: {workspaceKey:string; tabs:ViewerTab[]; activeTabId:string|null}) {
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width: 768px)').matches)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 768px)')
    const update = () => setCompact(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const [tree, setTree] = useState(() => readLayout(workspaceKey, tabs.map(t=>t.id), activeTabId))
  const hiddenSessionKeys = useStore(s=>s.hiddenSessions.join('\0'))
  const workspaceSessionIds = useStore(s=>Object.values(s.sessions).filter(session=>JSON.stringify([session.host||'local',session.cwd||'~'])===workspaceKey).map(session=>session.id).join('\0'))
  useEffect(()=>{ useStore.getState().ensureSessionTabs(workspaceKey) },[workspaceKey,workspaceSessionIds,hiddenSessionKeys])
  const focused = useRef(leaves(tree).find(p=>p.tabIds.includes(activeTabId||''))?.id || leaves(tree)[0].id)
  const ids = tabs.map(t=>t.id).join('\0')
  const displayedTree = useMemo(()=>syncTree(tree,tabs.map(t=>t.id),activeTabId,focused.current),[tree,ids,activeTabId])
  useLayoutEffect(() => {
    setTree(prev => {
      const next = syncTree(prev, tabs.map(t=>t.id), activeTabId, focused.current)
      focused.current = leaves(next).find(p=>p.tabIds.includes(activeTabId||''))?.id || leaves(next)[0].id
      return next
    })
  }, [ids, activeTabId])
  useEffect(() => { saveLayout(workspaceKey, tree) }, [workspaceKey, tree])

  const select = (pane:string, id:string) => {
    pane = leaves(displayedTree).find(p => p.tabIds.includes(id))?.id || pane
    focused.current = pane
    const state = useStore.getState(), tab = tabs.find(t=>t.id===id)
    if (tab?.type==='terminal' && tab.sessionId) {
      state.acknowledgeCompletion(tab.sessionId)
      if (state.activeId!==tab.sessionId || state._viewerState[workspaceKey]?.activeTabId!==id) { state.setActive(tab.sessionId); notifyActive(tab.sessionId) }
    } else if (state._viewerState[workspaceKey]?.activeTabId!==id) state.setActiveTab(id)
    setTree(prev => leaves(prev).find(p=>p.id===pane)?.activeTabId===id ? prev : mapTree(prev, n=>n.type==='leaf'&&n.id===pane ? {...n,activeTabId:id} : n))
  }
  // The conversations of the other sessions here, once this one is up: turning to them then shows them at once.
  useEffect(() => {
    const {sessions, activeId} = useStore.getState()
    const ids = workspaceSessionIds.split('\0').filter(id => id !== activeId && isAgentSession(sessions[id]))
    if (!ids.length || (navigator as {connection?: {saveData?: boolean}}).connection?.saveData) return
    const timer = window.setTimeout(() => void readPagesAhead(ids), 1500)
    return () => window.clearTimeout(timer)
  }, [workspaceKey, workspaceSessionIds])
  // A file named in a conversation. Stable, so a new tab doesn't draw every conversation again.
  const shown = useRef(displayedTree); shown.current = displayedTree
  const openNamed = useCallback((session:string, path:string, line:number) => {
    const from = leaves(shown.current).find(p=>p.tabIds.includes(`terminal:${session}`))
    if (from) focused.current = besidePane(shown.current, from.id, focused.current)
    void showLineOf(path, line, () => openPath(path, workspaceKey))
  }, [workspaceKey])
  const move = (id:string, pane:string, zone:DropZone) => {
    if (compact) return // Mobile tab reordering must not rewrite desktop pane membership.
    setTree(prev => {
      const next=moveTab(prev,id,pane,zone)
      focused.current=leaves(next).find(p=>p.tabIds.includes(id))?.id || pane
      return next
    })
    const state=useStore.getState(), tab=tabs.find(t=>t.id===id)
    if(tab?.type==='terminal'&&tab.sessionId){ state.setActive(tab.sessionId); notifyActive(tab.sessionId) } else state.setActiveTab(id)
  }
  // From the list of open files: next to the pane in use, in the one that shows another file or a new half.
  const beside = useRef<(id:string)=>void>(()=>{})
  beside.current = id => {
    const panes=leaves(displayedTree), from=panes.find(p=>p.id===focused.current)||panes[0]
    if(compact||from.activeTabId===id||panes.some(p=>p!==from&&p.tabIds.includes(id)))return select(from.id,id)
    const other=besidePane(displayedTree,from.id,'')
    move(id,other,other===from.id?'right':'center')
  }
  useEffect(()=>onBeside(id=>beside.current(id)),[])
  const inView = (compact?[activeTabId]:[activeTabId,...leaves(displayedTree).map(p=>p.activeTabId)]).filter((id,i,all):id is string=>!!id&&all.indexOf(id)===i).join('\0')
  useEffect(()=>{useInView.setState({ids:inView?inView.split('\0'):[]})},[inView])
  useEffect(()=>()=>useInView.setState({ids:[]}),[])
  const resize = (id:string, ratio:number) => setTree(prev=>mapTree(prev,n=>n.type==='split'&&n.id===id ? {...n,ratio:Math.max(.15,Math.min(.85,ratio))}:n))
  const merge = () => setTree(newLeaf(tabs.map(t=>t.id),activeTabId))
  if (!tabs.length) return <div className="viewer-empty">왼쪽에서 에이전트 세션이나 파일을 선택하세요.</div>
  // Present all tabs in one full-width pane on phones. Only the original tree
  // is persisted, so rotating/resizing back restores the desktop split layout.
  const visibleTree:TreeNode = compact ? {type:'leaf',id:'mobile-view',tabIds:tabs.map(t=>t.id),activeTabId:activeTabId||tabs[0].id} : displayedTree
  return <div className={`viewer-inner${compact?' compact-viewer':''}`}><OpenNamed.Provider value={openNamed}><RenderNode node={visibleTree} tabs={tabs} activeTabId={activeTabId} onSelect={select} onClose={(_pane,id)=>useStore.getState().closeTab(id,workspaceKey)} onMove={move} onResize={resize} onMerge={merge} compact={compact} split={!compact&&displayedTree.type==='split'} /></OpenNamed.Provider></div>
}

interface PaneActions {
  tabs:ViewerTab[]; activeTabId:string|null; split:boolean; compact:boolean
  onSelect:(pane:string,id:string)=>void; onClose:(pane:string,id:string)=>void
  onMove:(id:string,pane:string,zone:DropZone)=>void
  onResize:(id:string,ratio:number)=>void; onMerge:()=>void
}
function RenderNode({node,...actions}: {node:TreeNode}&PaneActions) {
  const ref=useRef<HTMLDivElement>(null)
  if(node.type==='leaf')return <LeafPane node={node} {...actions} />
  const horizontal=node.direction==='horizontal'
  return <div ref={ref} className={`workbench-split split-${node.direction}`}>
    <div className="workbench-split-child" style={{flex:node.ratio}}><RenderNode node={node.children[0]} {...actions}/></div>
    <div className="workbench-split-resizer" role="separator" tabIndex={0} aria-label="분할 크기 조절" aria-orientation={horizontal?'vertical':'horizontal'} aria-valuenow={Math.round(node.ratio*100)} aria-valuemin={15} aria-valuemax={85}
      onKeyDown={e=>{if(['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(e.key)){e.preventDefault();actions.onResize(node.id,node.ratio+(['ArrowLeft','ArrowUp'].includes(e.key)?-.05:.05))}}}
      onPointerDown={e=>{e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId)}}
      onPointerMove={e=>{if(!e.currentTarget.hasPointerCapture(e.pointerId))return;const r=ref.current?.getBoundingClientRect();if(r)actions.onResize(node.id,horizontal?(e.clientX-r.left)/r.width:(e.clientY-r.top)/r.height)}}
      onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId)}} />
    <div className="workbench-split-child" style={{flex:1-node.ratio}}><RenderNode node={node.children[1]} {...actions}/></div>
  </div>
}

const KEPT = 3   // of each kind, per pane
/** Quiet after the last scroll before a tab's place is stored (ms). */
const VIEW_REST = 300
/** A tab whose document lives in its own editor (Hangul, Word, Excel, PowerPoint). */
const keepsEditor = (tab: ViewerTab) => tab.type === 'file' && tab.path.startsWith('/') && OFFICE.has(extOf(tab.name))
/** A Markdown page: kept, it goes on following its file behind another tab, and
 *  coming back shows what an agent wrote at once, where the reader was. Drawn
 *  anew it showed the old text first and fetched every picture again. */
const keepsPage = (tab: ViewerTab) => tab.type === 'markdown' && isEditableFile(tab)
const NO_MEMOS: Memo[] = []

function LeafPane({ node, tabs, activeTabId, split, compact, onClose, onSelect, onMove, onMerge }: {node:PaneNode}&PaneActions) {
  const [dropZone, setDropZone] = useState<DropZone|null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const updateTab = useStore(s => s.updateTab)
  const markTabSaved = useStore(s => s.markTabSaved)
  const ownerKey = useStore(viewerKey)
  const picked = tabs.find(t => t.id === node.activeTabId) || tabs.find(t => node.tabIds.includes(t.id))
  // The strip shows the tab as picked at once, and the page is drawn right after: drawn
  // together, a long conversation or document held the click unanswered until it was done.
  const drawnId = useDeferredValue(picked?.id)
  const activeTab = tabs.find(t => t.id === drawnId) || picked
  // In view and still without its text: it goes before the workspace's others.
  useEffect(() => { if (picked?.pending) void readTab(ownerKey, picked) }, [ownerKey, picked?.id, picked?.pending])

  const isTextTab = activeTab && (activeTab.type === 'code' || activeTab.type === 'markdown' || activeTab.type === 'latex' || activeTab.type === 'notebook')
  const isNb = activeTab?.type === 'notebook'
  // A document's editor holds its unsaved work and undo, and takes seconds to open: the last
  // few opened here stay mounted (hidden) while another tab shows, and the last few Markdown
  // pages. An editor with unsaved work isn't let go.
  const [kept, setKept] = useState<string[]>([])
  const keeps = !!activeTab && (keepsEditor(activeTab) || keepsPage(activeTab))
  useEffect(() => {
    setKept(list => {
      const here = list.filter(id => node.tabIds.includes(id))
      if (!activeTab || !keeps) return here.length === list.length ? list : here
      const next = [activeTab.id, ...here.filter(id => id !== activeTab.id)]
      const isPage = (id: string) => { const t = tabs.find(x => x.id === id); return !!t && keepsPage(t) }
      const mine = next.filter(id => isPage(id) === isPage(activeTab.id))
      for (let i = mine.length - 1, over = mine.length - KEPT; i > 0 && over > 0; i--) if (!documentDirty(mine[i])) { next.splice(next.indexOf(mine[i]), 1); over-- }
      return next
    })
  }, [activeTab?.id, keeps, node.tabIds.join('\n')])
  // The tab in view goes in at once, so its editor mounts once, where it will stay.
  const keepNow = (activeTab && keeps && !kept.includes(activeTab.id) ? [activeTab.id, ...kept] : kept).filter(id => node.tabIds.includes(id))
  // Images aren't edited here; they reload when the file changes (a PDF follows its file itself).
  const fileChanges = useFileChanges(activeTab && activeTab.type === 'image' && activeTab.path.startsWith('/') ? activeTab.path : undefined)

  // ── Memo state ──
  const [memos, setMemos] = useState<Memo[]>([])
  const [notesBusy,setNotesBusy]=useState(false)
  const notePath=useRef(activeTab?.path);notePath.current=activeTab?.path
  const [selInfo, setSelInfo] = useState<{ startLine: number; startCol: number; endLine: number; endCol: number; selectedText: string } | null>(null)
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null)
  const pendingSelRef = useRef<{ startLine: number; startCol: number; endLine: number; endCol: number; text: string } | null>(null)

  useEffect(() => {
    let alive=true
    setMemos([]);setSelInfo(null);setCtxMenu(null);pendingSelRef.current=null
    if (!isTextTab || !activeTab) {setNotesBusy(false);return}
    setNotesBusy(true)
    api.loadNotes(activeTab.path).then(res=>{if(alive)setMemos(res.notes||[])}).catch(()=>{}).finally(()=>{if(alive)setNotesBusy(false)})
    return()=>{alive=false}
  }, [activeTab?.id])

  // ── Right-click on selected text → context menu (used by CodeEditor) ──
  const handleCtxMenu = useCallback((info: SelectionInfo) => {
    pendingSelRef.current = { startLine: info.startLine, startCol: info.startCol, endLine: info.endLine, endCol: info.endCol, text: info.text }
    setCtxMenu({ x: info.x, y: info.y })
  }, [])

  const addNoteFromCtx = () => {
    if (!pendingSelRef.current) return
    setSelInfo({ ...pendingSelRef.current, selectedText: pendingSelRef.current.text })
    setCtxMenu(null)
    pendingSelRef.current = null
  }

  // Where the reader is goes to the tab once scrolling rests: each update renders
  // every pane again (a terminal, a conversation, kept editors), and scroll events
  // come dozens a second.
  const pendingView = useRef<{id: string; owner: string; view: NonNullable<ViewerTab['viewState']>} | null>(null)
  const viewTimer = useRef(0)
  const flushView = useCallback(() => {
    window.clearTimeout(viewTimer.current); viewTimer.current = 0
    const pending = pendingView.current; pendingView.current = null
    if (pending) useStore.getState().updateTabView(pending.id, pending.view, pending.owner)
  }, [])
  const rememberView = useCallback((view: NonNullable<ViewerTab['viewState']>) => {
    if (!activeTab) return
    const pending = pendingView.current
    if (pending && (pending.id !== activeTab.id || pending.owner !== ownerKey)) flushView()
    pendingView.current = {id: activeTab.id, owner: ownerKey, view: {...pendingView.current?.view, ...view}}
    window.clearTimeout(viewTimer.current)
    viewTimer.current = window.setTimeout(flushView, VIEW_REST)
  }, [activeTab?.id, ownerKey, flushView])
  useEffect(() => flushView, [activeTab?.id, flushView])
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el || !activeTab) return
    el.scrollTop = activeTab.viewState?.scrollTop || 0
    el.scrollLeft = activeTab.viewState?.scrollLeft || 0
    const save = () => rememberView({scrollTop: el.scrollTop, scrollLeft: el.scrollLeft})
    el.addEventListener('scroll', save)
    return () => { el.removeEventListener('scroll', save) }
  }, [activeTab?.id])

  // ── Memo CRUD ──
  const saveMemoList=async(updated:Memo[])=>{
    if(!activeTab||notesBusy)return false
    const path=activeTab.path
    setNotesBusy(true)
    try{
      const result=await api.saveNotes(path,updated)
      if(result.ok===false)return false
      if(notePath.current===path)setMemos(updated)
      return true
    }finally{if(notePath.current===path)setNotesBusy(false)}
  }
  const handleSaveMemo=async(newMemo:Memo)=>{
    const path=activeTab?.path
    if(await saveMemoList([...memos,newMemo])&&notePath.current===path)setSelInfo(null)
  }
  const deleteMemo=(idx:number)=>saveMemoList(memos.filter((_,i)=>i!==idx))

  const memoRequest=()=>{
    const parts=[`파일: ${activeTab?.path}`, '다음 메모에 따라 수정해 주세요. 선택 문장을 기준으로 위치를 확인해 주세요.']
    for(const m of [...memos].sort((a,b)=>a.startLine-b.startLine)){
      parts.push(`\n${m.startLine>0?`[L${m.startLine}${m.endLine!==m.startLine?'-'+m.endLine:''}] `:''}요청: ${m.text}`)
      if(m.selectedText)parts.push('선택 문장:\n'+m.selectedText.split('\n').map(line=>'> '+line).join('\n'))
    }
    return parts.join('\n')
  }

  // Open files follow the disk by themselves; ↻ is for anything that doesn't.
  const followsDisk = isEditableFile(activeTab) || isNb || ((activeTab?.type === 'pdf' || activeTab?.type === 'image' || activeTab?.type === 'file') && !!activeTab?.path.startsWith('/'))
  const refreshTab = async () => {
    if (!activeTab) return
    if (activeTab.dirty && !window.confirm('저장하지 않은 변경을 버리고 파일을 다시 불러올까요?')) return
    if (activeTab.type === 'pdf' || activeTab.type === 'image') {
      updateTab(activeTab.id, activeTab.content.split('&_t=')[0] + '&_t=' + Date.now())
    } else if (activeTab.type === 'diff') {
      // A diff is git's answer for its folder, not a file: ask git again.
      try {
        const r = await api.gitDiff(activeTab.path)
        const name = (activeTab.path.split('/').filter(Boolean).pop() || activeTab.path) + (r.truncated ? ' (일부)' : '')
        useStore.getState().openDiffTab(activeTab.path, name, r.isRepo ? r.diff || '' : '')
      } catch {}
    } else {
      try {
        const res = await api.readFile(activeTab.path)
        const content = res.content || ''
        const current = useStore.getState()._viewerState[ownerKey]?.tabs.find(t => t.id === activeTab.id)
        if (!current || current.content !== activeTab.content) {
          useToasts.getState().push('다시 불러오는 동안 편집 내용이 변경되어 새로고침을 취소했습니다.')
          return
        }
        updateTab(activeTab.id, content, ownerKey)
        markTabSaved(activeTab.id, content, res.version, ownerKey)  // reloaded from disk → clean
      } catch {}
    }
  }

  // ↓ saves a file as it is on disk (a tab with unsaved edits saves first); a
  // notebook as this page holds it, outputs included; a diff or log as shown.
  const downloadTab = async () => {
    if (!activeTab) return
    const onDisk = activeTab.path.startsWith('/')
    if (activeTab.type === 'notebook') {
      downloadText(activeTab.name, useNotebooks.getState().records[activeTab.path]?.content || activeTab.content, 'application/x-ipynb+json')
    } else if ((activeTab.type === 'pdf' || activeTab.type === 'image' || activeTab.type === 'file') && onDisk) {
      downloadFile(activeTab.path)
    } else if (isEditableFile(activeTab)) {
      const saved = activeTab.dirty ? await useStore.getState().saveTab(activeTab.id, ownerKey) : null
      if (saved && !saved.ok) { useToasts.getState().push('저장하지 못해 이 탭의 내용을 내려받습니다.'); downloadText(activeTab.name, activeTab.content); return }
      downloadFile(activeTab.path)
    } else downloadText(activeTab.name, activeTab.content)
  }

  const [copied, setCopied] = useState(false)
  const copyContent = async () => {
    if (!activeTab || activeTab.type === 'terminal' || activeTab.type === 'pdf' || activeTab.type === 'image' || activeTab.type === 'file') return
    try { await navigator.clipboard.writeText(activeTab.content); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch {}
  }

  const actions = (
    <div className="vtab-actions">
      <button className="vtab-action vtab-action-split" title="좌우 분할 (선택한 탭을 오른쪽으로)" aria-label="좌우 분할" disabled={node.tabIds.length<2} onClick={()=>activeTab&&onMove(activeTab.id,node.id,'right')}><WorkbenchIcon name="split-right"/></button>
      <button className="vtab-action vtab-action-split" title="상하 분할 (선택한 탭을 아래로)" aria-label="상하 분할" disabled={node.tabIds.length<2} onClick={()=>activeTab&&onMove(activeTab.id,node.id,'bottom')}><WorkbenchIcon name="split-down"/></button>
      {split&&<button className="vtab-action vtab-action-split" title="분할 합치기" aria-label="분할 합치기" onClick={onMerge}><WorkbenchIcon name="merge"/></button>}
      {isTextTab && <button className="vtab-action" onClick={copyContent} title="내용 복사" aria-label="내용 복사"><WorkbenchIcon name={copied ? 'check' : 'copy'}/></button>}
      {activeTab?.type !== 'terminal' && <button className="vtab-action" onClick={() => void downloadTab()} title="내려받기" aria-label="내려받기"><WorkbenchIcon name="download"/></button>}
      {activeTab?.type !== 'terminal' && !followsDisk && <button className="vtab-action" onClick={refreshTab} title="다시 불러오기" aria-label="다시 불러오기"><WorkbenchIcon name="refresh"/></button>}
      {isTextTab && memos.length > 0 && (
        <MemoChatButton ownerKey={ownerKey} count={memos.length} disabled={notesBusy} compose={memoRequest} onPut={() => void saveMemoList([])} />
      )}
    </div>
  )

  return (
    <div className={`leaf-pane ${node.activeTabId===activeTabId?'focused-pane':''}`} data-pane-id={node.id}
      onPointerDownCapture={e=>{if(!(e.target as HTMLElement).closest('.vtab-bar, .workspace-tabs-popup, .slide, .slide-backdrop, a')&&picked)onSelect(node.id,picked.id)}}
      onFocusCapture={e=>{if(!(e.target as HTMLElement).closest('.vtab-bar, .workspace-tabs-popup, .slide, .slide-backdrop, a')&&picked&&node.activeTabId!==activeTabId)onSelect(node.id,picked.id)}}
      onDragEnd={()=>setDropZone(null)}
      onDragOver={e=>{
        if(!e.dataTransfer.types.includes('application/agentboard-tab')||(e.target as HTMLElement).closest('.vtab-bar'))return
        e.preventDefault();const r=e.currentTarget.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height
        setDropZone(x<.22?'left':x>.78?'right':y<.25?'top':y>.75?'bottom':'center')
      }}
      onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDropZone(null)}}
      onDrop={e=>{document.body.classList.remove('dragging-viewer-tab');const id=e.dataTransfer.getData('application/agentboard-tab');if(!id)return;e.preventDefault();onMove(id,node.id,dropZone||'center');setDropZone(null)}}
    >
      {compact
        ? <PhoneTabs workspaceKey={ownerKey} tabs={tabs} activeId={picked?.id||null} onSelect={id=>onSelect(node.id,id)} onClose={id=>onClose(node.id,id)} actions={actions} />
        : <WorkspaceTabs tabs={tabs} paneIds={node.tabIds} activeId={picked?.id||null}
          onSelect={id=>onSelect(node.id,id)} onClose={id=>onClose(node.id,id)}
          onDrop={(id,target,after)=>{onMove(id,node.id,'center');useStore.getState().reorderTab(id,target,after);setDropZone(null)}} actions={actions} />}
      {/* The tab strip sits on the frame; what the tab shows is one sheet under it. */}
      <div className="pane-sheet">
      <div className="viewer-body">
      <div ref={contentRef} className={`viewer-content ${activeTab?.type === 'terminal' ? 'terminal-tab-content' : ''}`} onClick={e => {
        setCtxMenu(null)
        const link=(e.target as HTMLElement).closest('a')
        const href=link?.getAttribute('href')
        // A web link opens in a new tab of the browser, never in place of the app.
        if(href&&/^https?:\/\//i.test(href)&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey){e.preventDefault();window.open(href,'_blank','noopener,noreferrer')}
      }}>
        {/* A tab that fails to draw shows its error in its own place; the rest of the app stays. */}
        <ErrorBoundary key={activeTab?.id} where={activeTab ? `${activeTab.type} ${activeTab.type === 'terminal' ? '' : extOf(activeTab.name)}` : 'pane'}>
        {!activeTab ? <div className="viewer-empty">Drop here</div>
          : activeTab.pending ? <div className="viewer-empty viewer-loading">불러오는 중…</div>
          : activeTab.missing ? <div className="viewer-empty">파일을 읽지 못했습니다. 지워졌거나 옮겨졌을 수 있습니다.<br/>{activeTab.path}</div>
          : activeTab.type === 'terminal' ? <TerminalTab key={activeTab.sessionId} sessionId={activeTab.sessionId!} />
          : activeTab.type === 'diff' ? <DiffView diff={activeTab.content} />
          : activeTab.type === 'pdf' ? <PdfViewer key={activeTab.id} url={activeTab.content} path={activeTab.path.startsWith('/') ? activeTab.path : undefined} viewState={activeTab.viewState} onViewChange={rememberView} mark={<KindMark kind={kindOfTab(activeTab)}/>} />
          : activeTab.type === 'image' ? <FileContent key={activeTab.id} content={fileChanges ? `${activeTab.content}&_v=${fileChanges}` : activeTab.content} type="image" lang="" mark={<KindMark kind={kindOfTab(activeTab)}/>} />
          : keepNow.includes(activeTab.id) ? null
          : activeTab.type === 'file' ? <FileView key={activeTab.id} tab={activeTab} ownerKey={ownerKey}/>
          : isNb ? <NotebookView key={activeTab.path} tab={activeTab} ownerKey={ownerKey} />
          : <DocSurface key={activeTab.id} tab={activeTab} ownerKey={ownerKey} memos={memos} onContextMenu={handleCtxMenu} onViewChange={rememberView} />
        }
        </ErrorBoundary>
        {keepNow.map(id => {
          const t = tabs.find(x => x.id === id), away = id !== activeTab?.id
          if (!t || t.type !== 'file' && (t.pending || t.missing)) return null   // a page has nothing to draw yet
          return <div key={id} className="viewer-kept" hidden={away || !!t.pending || !!t.missing}><ErrorBoundary where={`${t.type} ${extOf(t.name)}`}>
            {t.type === 'file' ? <FileView tab={t} ownerKey={ownerKey}/>
              : <DocSurface tab={t} ownerKey={ownerKey} away={away} memos={away ? NO_MEMOS : memos} onContextMenu={handleCtxMenu} onViewChange={away ? undefined : rememberView}/>}
          </ErrorBoundary></div>
        })}
      </div>
      </div>
      {dropZone&&<div className={`pane-drop-overlay pane-drop-${dropZone}`}>{dropZone==='center'?'이 화면으로 탭 이동':'여기에 화면 분할'}</div>}
      {ctxMenu && (
        <div className="ctx-menu" style={{ left: ctxMenu.x, top: ctxMenu.y }} onClick={e => e.stopPropagation()}>
          <button className="ctx-menu-item" disabled={notesBusy} onClick={addNoteFromCtx}><WorkbenchIcon name="plus"/>메모 추가</button>
        </div>
      )}
      {selInfo && (
        <MemoInputPanel busy={notesBusy} selInfo={selInfo} onSave={handleSaveMemo} onCancel={() => setSelInfo(null)} />
      )}
      {isTextTab && memos.length > 0 && !selInfo && (
        <div className="memo-list">
          {memos.map((m,i)=>({m,i})).sort((a,b)=>a.m.startLine-b.m.startLine).map(({m,i}) => (
            <div key={i} className="memo-item">
              <span className="memo-item-range">{m.startLine===0?'선택 문장':m.startCol ? `L${m.startLine}:${m.startCol}-${m.endLine}:${m.endCol}` : `L${m.startLine}${m.endLine !== m.startLine ? `-${m.endLine}` : ''}`}</span>
              <span className="memo-item-text">{m.text}</span>
              <button className="memo-item-del" disabled={notesBusy} onClick={() => deleteMemo(i)}>&times;</button>
            </div>
          ))}
        </div>
      )}
      </div>
    </div>
  )
}

/** Unified-diff viewer (git changes) — colored, read-only. */
function DiffView({ diff }: { diff: string }) {
  if (!diff.trim()) return <div className="viewer-empty">변경 사항이 없습니다 (git HEAD 대비)</div>
  const lines = diff.split('\n'), kinds = diffKinds(lines)
  return (
    <pre className="diff-view">
      {lines.map((l, i) => <div key={i} className={`dl dl-${kinds[i]}`}>{l || ' '}</div>)}
    </pre>
  )
}

/** Isolated memo input — typing here does NOT re-render FileContent */
function MemoInputPanel({ selInfo, onSave, onCancel, busy }: {
  selInfo: { startLine: number; startCol: number; endLine: number; endCol: number; selectedText: string }
  busy:boolean
  onSave: (memo: Memo) => void
  onCancel: () => void
}) {
  const [text, setText] = useState('')
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { setTimeout(() => ref.current?.focus(), 50) }, [])

  const save = () => {
    if (busy||!text.trim()) return
    onSave({ startLine: selInfo.startLine, startCol: selInfo.startCol, endLine: selInfo.endLine, endCol: selInfo.endCol, text: text.trim(), selectedText: selInfo.selectedText })
  }

  return (
    <div className="memo-panel">
      <div className="memo-panel-header">
        <span className="memo-panel-range">
          {selInfo.startLine>0?`L${selInfo.startLine}–${selInfo.endLine}`:'선택 문장'}
        </span>
        <span className="memo-panel-excerpt">{selInfo.selectedText.slice(0, 60)}{selInfo.selectedText.length > 60 ? '...' : ''}</span>
        <button className="btn btn-xs" onClick={onCancel}>&times;</button>
      </div>
      <textarea
        ref={ref}
        className="memo-textarea"
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder="수정 요청을 입력하세요…"
        rows={2}
        onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save() }}
      />
      <div className="memo-panel-actions">
        <button className="btn btn-xs" onClick={onCancel}>취소</button>
        <button className="btn btn-xs btn-primary" onClick={save} disabled={busy||!text.trim()}>{busy?'저장 중…':'메모 저장'}</button>
      </div>
    </div>
  )
}

const TerminalTab = memo(function TerminalTab({ sessionId }: { sessionId: string }) {
  const session = useStore(s => s.sessions[sessionId])
  if (!session) return <div className="viewer-empty">종료되거나 제거된 세션입니다. 이 탭을 닫아 주세요.</div>
  return <><TerminalPane sessionId={sessionId} /><InputCard key={sessionId} sessionId={sessionId} /></>
})
