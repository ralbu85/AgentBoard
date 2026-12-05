import {uiId} from './uiId'
import { create } from 'zustand'
import type { Session, WsMessage, SpawnProfile, SessionStateSnapshot } from './types'
import { useToasts } from './toasts'
import { browserUrl } from './components/Viewer/browserUrl'
import { api, type SaveResult } from './api'
import { mergeShared, readsFile, sharedTab, tabFromShared, isShared, type SharedTab, type SharedSelection, type SharedView } from './sharedTabs'

export interface ViewerTab {
  id: string
  name: string
  path: string
  content: string
  type: 'code' | 'markdown' | 'latex' | 'pdf' | 'image' | 'diff' | 'notebook' | 'terminal' | 'browser'
  lang: string
  dirty?: boolean
  version?: string
  disk?: string      // the file's content at `version`: the base when the tab and an agent both changed it
  browser?: { history: string[]; index: number }
  sessionId?: string
  viewState?: { scrollTop?: number; scrollLeft?: number; page?: number; zoom?: number; pageOffset?: number; pdfScrollLeft?: number; cursor?: number; editorScroll?: number }
  pending?: boolean  // opened before its text arrived from disk
  missing?: boolean  // the file could not be read
}

/** A text file on disk that the viewer edits and saves itself (not a log
 *  capture, a diff or a notebook, which saves through its kernel session). */
export const isEditableFile = (tab?: ViewerTab) =>
  !!tab && (tab.type === 'code' || tab.type === 'markdown' || tab.type === 'latex') && tab.path.startsWith('/')
// One write at a time per tab, so autosave and a closing tab never race.
const saveChains = new Map<string, Promise<SaveResult | null>>()

interface AppState {
  _sessionStateRevision: number
  applySessionState: (snapshot: SessionStateSnapshot) => void
  workspaceActivity: Record<string, number>
  workspaceOrderBaseline: Record<string, number>
  activityError: string
  _sessionViewRevision:number
  _sessionViewReady:boolean
  _sessionOrders:Record<string,string[]>
  applySessionView:(view:SharedView)=>void
  // Every device's open tabs per workspace, the tab last picked in each, and the last pick anywhere.
  _sharedTabs: Record<string, SharedTab[]>
  _sharedSelected: Record<string, string>
  _sharedLast: SharedSelection | null
  _reconcileTabs: (key: string) => void
  /** Continue on this device where another device left off; false when there is nothing newer. */
  continueElsewhere: (since?: number) => boolean
  connection: 'connecting' | 'online' | 'offline'
  hiddenSessions: string[]
  setSessionHidden: (id: string, hidden: boolean) => void
  sessions: Record<string, Session>
  activeId: string | null
  titles: Record<string, string>
  tunnelUrl: string | null

  // Viewer tabs per workspace (host + root path)
  _restoredWorkspaces: Record<string, boolean>
  updateTabView: (id: string, view: NonNullable<ViewerTab['viewState']>, key?: string) => void
  reorderTab: (id: string, target: string, after?: boolean) => void
  ensureSessionTabs: (key: string) => void
  _viewerState: Record<string, { tabs: ViewerTab[]; activeTabId: string | null }>
  viewerTabs: ViewerTab[]       // computed: current session's tabs
  activeTabId: string | null    // computed: current session's active tab

  // Completion flash tracking
  _completedAt: Record<string, number>
  unreadCompletions: string[]
  acknowledgeCompletion: (id: string) => Promise<void>

  // Correlation map for spawns: reqId -> new session id (so the spawner can
  // match its own session, even amid concurrent spawns on the same host).
  _spawnReqs: Record<string, string>
  _pendingSpawnReqs: Record<string, string>

  // Spawn modal open state + optional pre-fill (folder/host), so any component
  // (e.g. a folder header's "+ new session here") can launch it pre-filled.
  spawnOpen: boolean
  spawnPreset: { cwd?: string; host?: string }

  // The folder shown in the workspace file panel. Follows the selected folder
  // or the active session; null → fall back to the active session's cwd.
  workspaceCwd: string | null
  workspaceHost: string

  // How the workspace shows its sessions: one at a time, or all tiled.
  viewMode: 'single' | 'grid'

  // Launch profiles for the "+" button (Claude variants, Codex, terminal, …).
  profiles: SpawnProfile[]
  profileEditorOpen: boolean

  // Registered workspace folders — a workspace can exist with 0 sessions, so
  // these are tracked explicitly (persisted) in addition to session-derived ones.
  workspaceFolders: string[]
  workspaceModalOpen: boolean
  workspaceOrder: string[]
  hiddenWorkspaces: string[]

  // Actions
  openProfileEditor: () => void
  closeProfileEditor: () => void
  openWorkspaceModal: () => void
  closeWorkspaceModal: () => void
  addWorkspaceFolder: (cwd: string) => void
  removeWorkspaceFolder: (cwd: string, host?: string) => void
  reorderWorkspace: (key: string, before: string, after?: boolean) => void
  restoreWorkspace: (key: string) => void
  openSpawn: (preset?: { cwd?: string; host?: string }) => void
  closeSpawn: () => void
  setWorkspace: (cwd: string, host?: string) => void
  setViewMode: (m: 'single' | 'grid') => void
  upsertSession: (s: { id: string; cwd: string; cmd: string; host?: string }) => void
  loadProfiles: () => Promise<void>
  saveProfiles: (profiles: SpawnProfile[]) => Promise<void>
  setActive: (id: string | null) => void
  removeSession: (id: string) => void
  syncBrowserLocation: (id: string, url: string, title: string, key: string) => void
  openBrowser: (url?: string, key?: string) => void
  navigateBrowser: (id: string, url: string, key: string) => void
  stepBrowser: (id: string, delta: number, key: string) => void
  openTab: (tab: ViewerTab, key?: string) => void
  closeTab: (id: string, key?: string) => void
  updateTab: (tabId: string, content: string, key?: string) => void
  markTabSaved: (tabId: string, content?: string, version?: string, key?: string) => void
  /** Write a dirty file tab (version-checked); null when there was nothing to save. */
  saveTab: (tabId: string, key?: string) => Promise<SaveResult | null>
  openDiffTab: (path: string, name: string, diff: string) => void
  openLogTab: (sessionId: string, name: string, content: string) => void
  restoreViewerTabs: (sessionId: string) => Promise<void>
  setActiveTab: (id: string) => void
  handleMessage: (msg: WsMessage) => void
  effectiveState: (id: string) => string | null
  setSessions: (sessions: Session[]) => void
}

// Persist open-tab structure (not live content) per session, so a reload can
// re-open the same files — read fresh from disk on restore.
function persistViewer(sessionId: string, vs: { tabs: ViewerTab[]; activeTabId: string | null }) {
  try {
    const meta = vs.tabs
      // diffs and captured logs are derived/live, not files — re-run on demand,
      // never restored from disk (their `path` isn't a real file).
      .filter((t) => t.type !== 'diff' && !t.id.startsWith('log:'))
      .map((t) => ({
        id: t.id, path: t.path, name: t.name, type: t.type, lang: t.lang, sessionId: t.sessionId, browser: t.browser, viewState: t.viewState,
        content: (t.type === 'pdf' || t.type === 'image') ? t.content : undefined,
      }))
    localStorage.setItem(`agentboard.viewer.${sessionId}`, JSON.stringify({ tabs: meta, activeTabId: vs.activeTabId }))
  } catch { /* quota / disabled — ignore */ }
}

export function viewerKey(state: Pick<AppState, 'workspaceCwd' | 'workspaceHost' | 'activeId' | 'sessions'>): string {
  const session = state.activeId ? state.sessions[state.activeId] : undefined
  return JSON.stringify([state.workspaceHost || session?.host || 'local', state.workspaceCwd || session?.cwd || '~'])
}

function readStringList(key: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch { return [] }
}
function persistList(key: string, value: string[]) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage disabled */ }
}

function readWorkspaceBaseline(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem('agentboard.workspaceOrderBaseline') || '{}')
    return Object.fromEntries(Object.entries(value).filter(([, at]) => typeof at === 'number' && Number.isFinite(at))) as Record<string, number>
  } catch { return {} }
}

export function sessionLabel(session: Session, titles: Record<string, string>): string {
  const manual = titles[session.id]?.trim()
  const generic = /^(?:(?:claude|codex|agy|terminal|bash|zsh)\s*[·# ]*\d+|#\d+\s*(?:claude|codex|agy|terminal|bash|zsh))$/i
  if (manual && !generic.test(manual)) return manual
  if (session.taskTitle?.trim()) return session.taskTitle.trim()
  if (session.autoTitle?.trim()) return session.autoTitle.trim()
  if (/^(bash(?: --noprofile --norc)?|zsh)$/.test(session.cmd)) return '터미널'
  return `${session.cmd || session.process || '터미널'} · 제목 대기`
}

export const completionKey = (session: Session) => JSON.stringify([session.host || 'local', session.sessionName || session.id, session.cwd || '~'])

export const workspaceId = (cwd: string, host = 'local') => JSON.stringify([host, cwd])
export interface WorkspaceEntry { key: string; cwd: string; host: string; ids: string[] }
export function workspaceEntries(state: Pick<AppState, 'sessions' | 'workspaceFolders' | 'workspaceOrder' | 'hiddenWorkspaces' | 'hiddenSessions'> & Partial<Pick<AppState, 'workspaceActivity' | 'workspaceOrderBaseline'>>, includeHidden = false): WorkspaceEntry[] {
  const entries = new Map<string, WorkspaceEntry>()
  const add = (cwd: string, host = 'local', id?: string) => {
    const key = workspaceId(cwd, host)
    if (!entries.has(key)) entries.set(key, { key, cwd, host, ids: [] })
    if (id) entries.get(key)!.ids.push(id)
  }
  for (const cwd of state.workspaceFolders) add(cwd)
  for (const session of Object.values(state.sessions)) {
    if (!includeHidden && state.hiddenSessions.includes(completionKey(session))) continue
    add(session.cwd || '~', session.host || 'local', session.id)
  }
  // Keep removed empty/remote workspaces available for restoration as well.
  for (const key of [...state.workspaceOrder, ...state.hiddenWorkspaces]) {
    try { const [host, cwd] = JSON.parse(key); if (typeof host === 'string' && typeof cwd === 'string') add(cwd, host) } catch {}
  }
  const rank = new Map(state.workspaceOrder.map((key, i) => [key, i]))
  // Dragging preserves the chosen order until a subsequent request/completion.
  // Viewing a workspace, output streaming and unread acknowledgement do not
  // update the server's activity timestamps.
  const activity = (key: string) => {
    const at = state.workspaceActivity?.[key] || 0
    return at > (state.workspaceOrderBaseline?.[key] || 0) ? at : 0
  }
  return [...entries.values()].filter(e => includeHidden || !state.hiddenWorkspaces.includes(e.key))
    .sort((a, b) => activity(b.key) - activity(a.key) || (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity) || a.cwd.localeCompare(b.cwd) || a.host.localeCompare(b.host))
}

const restoringViewers = new Set<string>()
// The tab to show when a workspace this device hasn't opened yet is continued from another device.
const handoff = new Map<string, string>()

// Which device picked a tab, so a device continues only from another one.
const DEVICE = (() => {
  try {
    const saved = localStorage.getItem('agentboard.device')
    if (saved) return saved
    const id = uiId(); localStorage.setItem('agentboard.device', id); return id
  } catch { return uiId() }
})()

let sessionViewWrites=Promise.resolve()
// Changes to a workspace's tabs not yet answered: a shared list that arrives
// meanwhile predates them, so the workspace waits for the answer.
const tabWrites = new Map<string, number>()
const closingShared = new WeakMap<SharedTab[], Set<string>>()
function publishSessionView(change:object, key?:string):Promise<boolean>{
  if(!useStore.getState()._sessionViewReady)return Promise.resolve(false)
  if(key)tabWrites.set(key,(tabWrites.get(key)||0)+1)
  let saved=false
  sessionViewWrites=sessionViewWrites.then(async()=>{
    // A request that never answers (a dropped phone link) must not hold every later change.
    let timer=0
    const result=await Promise.race([api.changeSessionView(change),new Promise<{ok:false}>(resolve=>{timer=window.setTimeout(()=>resolve({ok:false}),15000)})])
    window.clearTimeout(timer)
    if(result.ok!==false){saved=true;useStore.getState().applySessionView(result)}
  }).catch(()=>{}).finally(()=>{
    if(!key)return
    const left=(tabWrites.get(key)||1)-1
    if(left)tabWrites.set(key,left)
    else {tabWrites.delete(key);useStore.getState()._reconcileTabs(key)}
  })
  return sessionViewWrites.then(()=>saved)
}

// The first time this device sees the shared tabs, every tab it kept before
// sharing joins them, workspace by workspace: the shared list starts as the
// union of every device's tabs. Done once, when all of them were accepted.
const MERGED='agentboard.tabs.merged'
function shareKeptTabs(){
  let keys:string[]=[]
  try{
    if(localStorage.getItem(MERGED))return
    keys=Object.keys(localStorage).filter(item=>item.startsWith('agentboard.viewer.["'))
  }catch{return}
  const sent=keys.map(item=>{
    const key=item.slice('agentboard.viewer.'.length)
    let kept:ViewerTab[]=[],onHub=false
    try{kept=JSON.parse(localStorage.getItem(item)||'null')?.tabs||[];onHub=JSON.parse(key)[0]==='local'}catch{/* not a workspace's tabs */}
    // Files are read from the hub's disk, so a remote workspace shares only web tabs.
    const tabs=kept.filter(tab=>onHub||tab.type==='browser')
      .map(tab=>sharedTab({...tab,name:tab.name||'',lang:tab.lang||'',content:tab.content||''})).filter(Boolean)
    return tabs.length?publishSessionView({action:'tab-seed',key,tabs},key):Promise.resolve(true)
  })
  void Promise.all(sent).then(done=>{if(done.every(Boolean))try{localStorage.setItem(MERGED,'1')}catch{/* storage disabled */}})
}
const publishTab=(key:string,tab:ViewerTab)=>{const entry=sharedTab(tab);if(entry)publishSessionView({action:'tab-open',key,tab:entry},key)}
const publishSelection=(key:string,id:string)=>publishSessionView({action:'tab-select',key,id,device:DEVICE})

// A tab opened from another device: its text comes from disk.
async function readTab(key:string, tab:ViewerTab){
  let loaded: Partial<ViewerTab>
  try {
    const res = await api.readFile(tab.path)
    loaded = typeof res?.content === 'string' ? {content: res.content, version: res.version, disk: res.content} : {missing: true}
  } catch { loaded = {missing: true} }
  useStore.setState(state => {
    const view = state._viewerState[key], current = view?.tabs.find(t => t.id === tab.id)
    if (!view || !current?.pending) return {}
    return {_viewerState: {...state._viewerState, [key]: {...view, tabs: view.tabs.map(t => t === current ? {...current, ...loaded, pending: false} : t)}}}
  })
}
function rememberedView(key:string, tab:ViewerTab):ViewerTab{
  try { const view = JSON.parse(localStorage.getItem(`agentboard.fileView.${key}:${tab.path}`) || 'null'); return view ? {...tab, viewState: view} : tab } catch { return tab }
}

export const useStore = create<AppState>((set, get) => ({
  _sessionStateRevision: -1,
  workspaceActivity: {},
  workspaceOrderBaseline: readWorkspaceBaseline(),
  activityError: '',
  applySessionState: snapshot => {
    if (snapshot.revision <= get()._sessionStateRevision) return
    set({_sessionStateRevision: snapshot.revision,
      ...(snapshot.workspaceActivity ? {workspaceActivity: snapshot.workspaceActivity} : {}),
      activityError: snapshot.activityError || ''})
    get().setSessions(snapshot.sessions)
    const state = get(), pending = {...state._pendingSpawnReqs}, ready = {...state._spawnReqs}
    for (const [request, id] of Object.entries(pending)) if (state.sessions[id]) {
      ready[request] = id
      delete pending[request]
    }
    set({_spawnReqs: ready, _pendingSpawnReqs: pending})
  },
  _sessionViewRevision:-1,
  _sessionViewReady:false,
  _sessionOrders:{},
  applySessionView:(view)=>{
    if(view.revision<=get()._sessionViewRevision)return
    const state=get(),hidden=new Set(state.hiddenSessions)
    for(const [key,closed] of Object.entries(view.visibility)){
      if(closed)hidden.add(key);else hidden.delete(key)
    }
    persistList('agentboard.hiddenSessions',[...hidden])
    const viewers={...state._viewerState}
    for(const [owner,current] of Object.entries(viewers)){
      const tabs=current.tabs.filter(t=>!t.sessionId||!state.sessions[t.sessionId]||!hidden.has(completionKey(state.sessions[t.sessionId])))
      viewers[owner]={tabs,activeTabId:tabs.some(t=>t.id===current.activeTabId)?current.activeTabId:tabs[0]?.id||null}
    }
    const current=viewers[viewerKey(state)],selected=current?.tabs.find(t=>t.id===current.activeTabId)
    const spaces=view.workspaces
    if(spaces){
      persistList('agentboard.workspaceFolders',spaces.folders);persistList('agentboard.workspaceOrder',spaces.order);persistList('agentboard.hiddenWorkspaces',spaces.hidden)
      try{localStorage.setItem('agentboard.workspaceOrderBaseline',JSON.stringify(spaces.baseline||{}))}catch{}
    }
    const firstView=!state._sessionViewReady
    set({_sessionViewReady:true,_sessionViewRevision:view.revision,_sessionOrders:view.orders,hiddenSessions:[...hidden],_viewerState:viewers,
      _sharedTabs:view.tabs||{},_sharedSelected:view.selected||{},_sharedLast:view.last||null,
      ...(spaces?{workspaceFolders:spaces.folders,workspaceOrder:spaces.order,hiddenWorkspaces:spaces.hidden,workspaceOrderBaseline:spaces.baseline||{}}:{}),
      ...(state.activeId&&state.sessions[state.activeId]&&hidden.has(completionKey(state.sessions[state.activeId]))?{activeId:selected?.sessionId||null}:{})})
    // Folders registered on this device before the list was shared join it.
    if(firstView&&(!spaces||state.workspaceFolders.some(cwd=>!spaces.folders.includes(cwd))))
      publishSessionView({action:'workspace-seed',folders:state.workspaceFolders,items:state.workspaceOrder,hiddenKeys:state.hiddenWorkspaces,baseline:state.workspaceOrderBaseline})
    // Sent before the lists below are applied, so they wait for this device's tabs.
    if(firstView)shareKeptTabs()
    for(const owner of Object.keys(viewers)){
      get().ensureSessionTabs(owner)
      get()._reconcileTabs(owner)
      persistViewer(owner,get()._viewerState[owner])
    }
  },
  _sharedTabs:{},
  _sharedSelected:{},
  _sharedLast:null,
  _reconcileTabs:key=>{
    const state=get(),shared=state._sharedTabs[key],view=state._viewerState[key]
    if(!shared||!view||!state._restoredWorkspaces[key]||tabWrites.get(key))return
    const merged=mergeShared(view.tabs,shared)
    // A tab being edited here stays open everywhere until its edit is saved:
    // shared again once per list that left it out, so a refusal can't loop.
    const reshared=closingShared.get(shared)||new Set<string>()
    closingShared.set(shared,reshared)
    for(const tab of merged.closing)if(!reshared.has(tab.id)){reshared.add(tab.id);publishTab(key,tab)}
    if(merged.tabs===view.tabs)return
    const tabs=merged.tabs.map(t=>merged.added.includes(t)?rememberedView(key,t):t)
    const index=view.tabs.findIndex(t=>t.id===view.activeTabId)
    const activeTabId=tabs.some(t=>t.id===view.activeTabId)?view.activeTabId:tabs[Math.min(Math.max(index,0),tabs.length-1)]?.id||null
    const next={tabs,activeTabId}
    set({_viewerState:{...state._viewerState,[key]:next}})
    persistViewer(key,next)
    for(const tab of tabs)if(tab.pending&&merged.added.some(t=>t.id===tab.id))void readTab(key,tab)
  },
  continueElsewhere:(since=-1)=>{
    const state=get(),last=state._sharedLast
    if(!last||last.device===DEVICE||last.revision<=since)return false
    const entry=workspaceEntries(state).find(e=>e.key===last.key)
    const sessionId=last.id.startsWith('terminal:')?last.id.slice('terminal:'.length):null
    if(!entry||(sessionId&&!entry.ids.includes(sessionId)))return false
    const view=state._viewerState[entry.key]
    if(view&&!view.tabs.some(t=>t.id===last.id))return false
    if(!view)handoff.set(entry.key,last.id)
    persistList('agentboard.lastWorkspace',[entry.host,entry.cwd])
    set({workspaceCwd:entry.cwd,workspaceHost:entry.host,
      activeId:sessionId||(entry.ids.includes(state.activeId||'')?state.activeId:entry.ids[0]||null),
      ...(view?{_viewerState:{...state._viewerState,[entry.key]:{...view,activeTabId:last.id}}}:{})})
    return true
  },
  connection: 'online',
  hiddenSessions: readStringList('agentboard.hiddenSessions'),
  setSessionHidden: (id, hidden) => {
    const state = get(), session = state.sessions[id]
    if (!session) return
    const key = completionKey(session)
    publishSessionView({action:'visibility',key,hidden})
    const next = hidden ? [...new Set([...state.hiddenSessions, key])] : state.hiddenSessions.filter(k => k !== key)
    persistList('agentboard.hiddenSessions', next)
    const viewers = {...state._viewerState}
    if (hidden) for (const [owner, view] of Object.entries(viewers)) {
      const tabs = view.tabs.filter(t => t.sessionId !== id)
      if (tabs.length === view.tabs.length) continue
      viewers[owner] = {tabs, activeTabId: tabs.some(t => t.id === view.activeTabId) ? view.activeTabId : tabs[0]?.id || null}
      persistViewer(owner, viewers[owner])
    }
    const currentView = viewers[viewerKey(state)]
    const selected = currentView?.tabs.find(t => t.id === currentView.activeTabId)
    set({hiddenSessions: next, _viewerState: viewers, ...(hidden && state.activeId === id ? {activeId: selected?.type === 'terminal' ? selected.sessionId || null : null} : {})})
  },
  sessions: {},
  activeId: null,
  titles: {},
  tunnelUrl: null,
  _viewerState: {},
  _restoredWorkspaces: {},
  _completedAt: {},
  unreadCompletions: [],
  acknowledgeCompletion: async id => {
    const session = get().sessions[id]
    if (!session?.completionUnread || !session.completionEvent) return
    // Apply only the server's receipt. A failed request must remain unread,
    // and an old click must not clear a newer completion on any device.
    const result = await api.acknowledgeCompletion(id, session.completionEvent)
    if (result.ok !== false) get().applySessionState(result)
  },
  _spawnReqs: {},
  _pendingSpawnReqs: {},
  spawnOpen: false,
  spawnPreset: {},
  workspaceCwd: null,
  workspaceHost: 'local',
  viewMode: ((typeof localStorage !== 'undefined' && localStorage.getItem('agentboard.viewMode')) as 'single' | 'grid') || 'single',
  profiles: [],
  profileEditorOpen: false,
  workspaceFolders: (() => {
    try { return JSON.parse(localStorage.getItem('agentboard.workspaceFolders') || '[]') } catch { return [] }
  })(),
  workspaceModalOpen: false,
  workspaceOrder: readStringList('agentboard.workspaceOrder'),
  hiddenWorkspaces: readStringList('agentboard.hiddenWorkspaces'),

  // These are unused placeholders — use selectors instead:
  // useStore(s => s._viewerState[s.activeId]?.tabs || [])
  viewerTabs: [],
  activeTabId: null,

  openSpawn: (preset = {}) => set({ spawnOpen: true, spawnPreset: preset }),
  closeSpawn: () => set({ spawnOpen: false, spawnPreset: {} }),
  setWorkspace: (cwd, host = 'local') => { persistList('agentboard.lastWorkspace', [host, cwd]); set({ workspaceCwd: cwd, workspaceHost: host }) },
  setViewMode: (m) => { try { localStorage.setItem('agentboard.viewMode', m) } catch {} ; set({ viewMode: m }) },
  // Optimistic insert so a just-created session's tab appears instantly; the
  // ws `spawned` event reconciles it (same id). No-op if it already arrived.
  upsertSession: (s) => set((state) => state.sessions[s.id] ? {} : {
    sessions: {
      ...state.sessions,
      [s.id]: {
        id: s.id, sessionName: '', cwd: s.cwd, cmd: s.cmd,
        status: 'running', aiState: null, process: '', createdAt: 0, memKB: 0,
        host: s.host || 'local',
      },
    },
  }),
  openProfileEditor: () => set({ profileEditorOpen: true }),
  closeProfileEditor: () => set({ profileEditorOpen: false }),
  openWorkspaceModal: () => set({ workspaceModalOpen: true }),
  closeWorkspaceModal: () => set({ workspaceModalOpen: false }),
  addWorkspaceFolder: (cwd) => set((state) => {
    const next = state.workspaceFolders.includes(cwd) ? state.workspaceFolders : [...state.workspaceFolders, cwd]
    const hidden = state.hiddenWorkspaces.filter(key => key !== workspaceId(cwd))
    persistList('agentboard.workspaceFolders', next)
    persistList('agentboard.hiddenWorkspaces', hidden)
    publishSessionView({action: 'workspace-add', key: workspaceId(cwd), cwd})
    return { workspaceFolders: next, hiddenWorkspaces: hidden }
  }),
  removeWorkspaceFolder: (cwd, host = 'local') => set((state) => {
    const key = workspaceId(cwd, host)
    const hidden = [...new Set([...state.hiddenWorkspaces, key])]
    persistList('agentboard.hiddenWorkspaces', hidden)
    publishSessionView({action: 'workspace-hide', key})
    const updates: Partial<AppState> = { hiddenWorkspaces: hidden }
    if (viewerKey(state) === key) {
      const next = workspaceEntries({ ...state, hiddenWorkspaces: hidden })[0]
      updates.workspaceCwd = next?.cwd || null
      updates.workspaceHost = next?.host || 'local'
      updates.activeId = next?.ids.find(id => state.sessions[id].status === 'running') || next?.ids[0] || null
    }
    return updates
  }),
  reorderWorkspace: (key, before, after = false) => set(state => {
    const keys = workspaceEntries(state).map(e => e.key)
    if (key === before || !keys.includes(key) || !keys.includes(before)) return {}
    const next = keys.filter(k => k !== key)
    next.splice(next.indexOf(before) + (after ? 1 : 0), 0, key)
    persistList('agentboard.workspaceOrder', next)
    const baseline = {...state.workspaceActivity}
    try { localStorage.setItem('agentboard.workspaceOrderBaseline', JSON.stringify(baseline)) } catch {}
    publishSessionView({action: 'workspace-order', items: next, baseline})
    return { workspaceOrder: next, workspaceOrderBaseline: baseline }
  }),
  restoreWorkspace: (key) => set(state => {
    const hidden = state.hiddenWorkspaces.filter(k => k !== key)
    persistList('agentboard.hiddenWorkspaces', hidden)
    const entry = workspaceEntries(state, true).find(e => e.key === key)
    const folders = entry?.host === 'local' && !state.workspaceFolders.includes(entry.cwd)
      ? [...state.workspaceFolders, entry.cwd] : state.workspaceFolders
    persistList('agentboard.workspaceFolders', folders)
    const order = entry && !state.workspaceOrder.includes(key) ? [...workspaceEntries(state, true).map(e => e.key)] : state.workspaceOrder
    persistList('agentboard.workspaceOrder', order)
    // Opening a listed workspace changes nothing to share.
    if (hidden.length !== state.hiddenWorkspaces.length || folders !== state.workspaceFolders || order !== state.workspaceOrder)
      publishSessionView({action: 'workspace-restore', key, cwd: folders !== state.workspaceFolders ? entry?.cwd : '', items: order !== state.workspaceOrder ? order : []})
    return { hiddenWorkspaces: hidden, workspaceFolders: folders, workspaceOrder: order }
  }),
  loadProfiles: async () => {
    try { const r = await api.profiles(); set({ profiles: Array.isArray(r?.profiles) ? r.profiles : [] }) }
    catch { /* keep empty */ }
  },
  saveProfiles: async (profiles) => {
    set({ profiles })  // optimistic
    try { const r = await api.saveProfiles(profiles); if (Array.isArray(r?.profiles)) set({ profiles: r.profiles }) }
    catch { useToasts.getState().push('프로필 저장 실패') }
  },
  setActive: (id) => set((state) => {
    const session = id ? state.sessions[id] : undefined
    if (!session) return { activeId: id }
    if(state.hiddenSessions.includes(completionKey(session)))publishSessionView({action:'visibility',key:completionKey(session),hidden:false})
    const hiddenSessions = state.hiddenSessions.filter(k => k !== completionKey(session))
    persistList('agentboard.hiddenSessions', hiddenSessions)
    const key = workspaceId(session.cwd || '~', session.host || 'local')
    persistList('agentboard.lastWorkspace', [session.host || 'local', session.cwd || '~'])
    const hidden = state.hiddenWorkspaces.filter(k => k !== key)
    if (hidden.length !== state.hiddenWorkspaces.length) { persistList('agentboard.hiddenWorkspaces', hidden); publishSessionView({action: 'workspace-restore', key}) }
    const current = state._viewerState[key] || { tabs: [], activeTabId: null }
    const tabId = `terminal:${id}`
    const tab: ViewerTab = { id: tabId, path: tabId, name: sessionLabel(session, state.titles), content: '', type: 'terminal', lang: '', sessionId: id! }
    const tabs = current.tabs.some(t => t.id === tabId) ? current.tabs : [...current.tabs, tab]
    if (state._restoredWorkspaces[key]) persistViewer(key, { tabs, activeTabId: tabId })
    if (current.activeTabId !== tabId || state.activeId !== id) publishSelection(key, tabId)
    return { hiddenSessions, activeId: id, workspaceCwd: session.cwd || '~', workspaceHost: session.host || 'local', hiddenWorkspaces: hidden,
      _viewerState: { ...state._viewerState, [key]: { tabs, activeTabId: tabId } } }
  }),

  syncBrowserLocation: (id, url, title, key) => set(state => {
    const view = state._viewerState[key], tab = view?.tabs.find(t=>t.id===id)
    if (!view || !tab || !browserUrl(url)) return {}
    const name = title?.slice(0,128) || new URL(url).host
    if (tab.name === name && tab.browser?.history[tab.browser.index] === url) return {}
    const next = {...view, tabs:view.tabs.map(t=>t.id===id?{...t,name,browser:{history:[url],index:0}}:t)}
    persistViewer(key,next)
    publishTab(key,next.tabs.find(t=>t.id===id)!)
    return {_viewerState:{...state._viewerState,[key]:next}}
  }),

  openBrowser: (input = '', owner) => {
    const state = get(), key = owner || viewerKey(state)
    const url = input ? browserUrl(input) : null
    if (input && !url) { useToasts.getState().push('HTTP 또는 HTTPS 주소를 입력해 주세요.'); return }
    const existing = state._viewerState[key]?.tabs.find(t=>t.type==='browser' && t.browser?.history[t.browser.index]===url)
    if (existing) {
      const current=state._viewerState[key], next={...current,activeTabId:existing.id}
      set({_viewerState:{...state._viewerState,[key]:next}});persistViewer(key,next);publishSelection(key,existing.id);return
    }
    const id = `browser:${uiId()}`
    state.openTab({id,path:id,name:url?new URL(url).host:'새 웹 탭',type:'browser',content:'',lang:'',browser:{history:url?[url]:[],index:url?0:-1}},key)
  },
  navigateBrowser: (id, input, key) => set(state => {
    const url=browserUrl(input), current=state._viewerState[key]
    if (!url || !current) return {}
    const tabs=current.tabs.map(tab=>{
      if(tab.id!==id||tab.type!=='browser')return tab
      const browser=tab.browser||{history:[],index:-1}
      const history=[...browser.history.slice(0,browser.index+1),url].slice(-50)
      return {...tab,name:new URL(url).host,browser:{history,index:history.length-1}}
    })
    const next={...current,tabs};persistViewer(key,next)
    const moved=tabs.find(t=>t.id===id);if(moved)publishTab(key,moved)
    return {_viewerState:{...state._viewerState,[key]:next}}
  }),
  stepBrowser: (id, delta, key) => set(state => {
    const current=state._viewerState[key];if(!current)return {}
    const tabs=current.tabs.map(tab=>{
      if(tab.id!==id||tab.type!=='browser'||!tab.browser)return tab
      const index=Math.max(0,Math.min(tab.browser.history.length-1,tab.browser.index+delta))
      const url=tab.browser.history[index]
      return url?{...tab,name:new URL(url).host,browser:{...tab.browser,index}}:tab
    })
    const next={...current,tabs};persistViewer(key,next)
    const moved=tabs.find(t=>t.id===id);if(moved)publishTab(key,moved)
    return {_viewerState:{...state._viewerState,[key]:next}}
  }),

  openTab: (tab, key) => {
    const { _viewerState } = get()
    const activeId = key || viewerKey(get())
    const cur = _viewerState[activeId] || { tabs: [], activeTabId: null }
    const existing = cur.tabs.find(t => t.path === tab.path)
    if (!existing && tab.type !== 'terminal') {
      try { tab = {...tab, viewState: JSON.parse(localStorage.getItem(`agentboard.fileView.${activeId}:${tab.path}`) || 'null') || tab.viewState} } catch {}
      if (tab.version !== undefined && !tab.dirty && tab.disk === undefined) tab = {...tab, disk: tab.content}
    }
    // A tab another device opened, whose text hasn't arrived here, takes the text just read.
    const filled = existing && (existing.pending || existing.missing) && !tab.pending && tab.version !== undefined
      ? {...existing, content: tab.content, version: tab.version, disk: tab.content, pending: false, missing: false} : existing
    const nextVs = existing
      ? { tabs: filled === existing ? cur.tabs : cur.tabs.map(t => t === existing ? filled! : t), activeTabId: existing.id }
      : { tabs: [...cur.tabs, tab], activeTabId: tab.id }
    set({ _viewerState: { ..._viewerState, [activeId]: nextVs } })
    persistViewer(activeId, nextVs)
    if (!existing) publishTab(activeId, tab)
    if (cur.activeTabId !== nextVs.activeTabId) publishSelection(activeId, nextVs.activeTabId)
  },

  closeTab: (id, key) => {
    const activeId = key || viewerKey(get())
    const drop = () => {
      const { _viewerState } = get()
      const cur = _viewerState[activeId] || { tabs: [], activeTabId: null }
      const tab = cur.tabs.find(t => t.id === id)
      if (tab?.type === 'terminal' && tab.sessionId && get().sessions[tab.sessionId]) {
        get().setSessionHidden(tab.sessionId, true)
        return
      }
      const idx = cur.tabs.findIndex(t => t.id === id)
      const next = cur.tabs.filter(t => t.id !== id)
      let nextActive = cur.activeTabId
      if (cur.activeTabId === id) {
        nextActive = next.length > 0 ? next[Math.min(idx, next.length - 1)].id : null
      }
      const nextVs = { tabs: next, activeTabId: nextActive }
      set({ _viewerState: { ..._viewerState, [activeId]: nextVs } })
      persistViewer(activeId, nextVs)
      if (tab && isShared(tab)) publishSessionView({action: 'tab-close', key: activeId, id}, activeId)
    }
    const tab = get()._viewerState[activeId]?.tabs.find(t => t.id === id)
    if (tab?.dirty && isEditableFile(tab)) {
      // Edits save themselves; finish the last one before the tab goes away.
      void get().saveTab(id, activeId).then(res => {
        if (res && !res.ok && !window.confirm(`저장하지 못했습니다: ${tab.name}\n${res.error}\n수정 내용을 버리고 닫을까요?`)) return
        drop()
      })
      return
    }
    if (tab?.dirty && !window.confirm(`저장하지 않은 변경이 있습니다: ${tab.name}\n닫을까요?`)) return
    drop()
  },

  updateTab: (tabId, content, key) => {
    const { _viewerState } = get()
    const activeId = key || viewerKey(get())
    const cur = _viewerState[activeId] || { tabs: [], activeTabId: null }
    const tabs = cur.tabs.map(t => t.id === tabId ? { ...t, content, dirty: true } : t)
    set({ _viewerState: { ..._viewerState, [activeId]: { ...cur, tabs } } })
  },

  markTabSaved: (tabId, content, version, key) => {
    const state = get()
    const owner = key || viewerKey(state)
    const cur = state._viewerState[owner]
    if (!cur) return
    const tabs = cur.tabs.map(t => t.id === tabId ? {
      ...t, dirty: content !== undefined && t.content !== content,
      version: version ?? t.version,
      disk: content !== undefined && version !== undefined ? content : t.disk,
    } : t)
    set({ _viewerState: { ...state._viewerState, [owner]: { ...cur, tabs } } })
  },

  saveTab: (tabId, key) => {
    const owner = key || viewerKey(get())
    const run = (saveChains.get(tabId) || Promise.resolve(null)).then(async () => {
      const tab = get()._viewerState[owner]?.tabs.find(t => t.id === tabId)
      if (!tab?.dirty || !isEditableFile(tab)) return null
      const value = tab.content
      const res = await api.saveFile(tab.path, value, tab.version)
      if (res.ok) get().markTabSaved(tabId, value, res.version, owner)
      return res
    }).catch((): SaveResult => ({ ok: false, conflict: false, error: '저장 실패' }))
    saveChains.set(tabId, run)
    void run.then(() => { if (saveChains.get(tabId) === run) saveChains.delete(tabId) })
    return run
  },

  openDiffTab: (path, name, diff) => {
    const { _viewerState } = get()
    const activeId = viewerKey(get())
    const id = `diff:${path}`
    const cur = _viewerState[activeId] || { tabs: [], activeTabId: null }
    const existing = cur.tabs.find(t => t.id === id)
    const tab: ViewerTab = { id, name: `⇄ ${name}`, path, content: diff, type: 'diff', lang: 'diff' }
    const tabs = existing ? cur.tabs.map(t => t.id === id ? tab : t) : [...cur.tabs, tab]
    set({ _viewerState: { ..._viewerState, [activeId]: { tabs, activeTabId: id } } })
  },

  openLogTab: (sessionId, name, content) => {
    const { _viewerState } = get()
    const activeId = viewerKey(get())
    // Ephemeral like diffs (id prefixed `log:`) — a live capture, not a file, so
    // it's excluded from persistViewer and re-fetched on demand, never restored.
    const id = `log:${sessionId}`
    const cur = _viewerState[activeId] || { tabs: [], activeTabId: null }
    const existing = cur.tabs.find(t => t.id === id)
    const tab: ViewerTab = { id, name: `📜 ${name}`, path: id, content, type: 'code', lang: '' }
    const tabs = existing ? cur.tabs.map(t => t.id === id ? tab : t) : [...cur.tabs, tab]
    set({ _viewerState: { ..._viewerState, [activeId]: { tabs, activeTabId: id } } })
  },

  restoreViewerTabs: async (key) => {
    const state = get()
    if (state._restoredWorkspaces[key] || restoringViewers.has(key)) return
    restoringViewers.add(key)
    const baseline = state._viewerState[key]
    let saved: {tabs?: ViewerTab[]; activeTabId?: string} | null = null
    try { saved = JSON.parse(localStorage.getItem(`agentboard.viewer.${key}`) || 'null') } catch {}
    if (!saved) {
      const legacyTabs: ViewerTab[] = []
      for (const session of Object.values(state.sessions)) {
        if (workspaceId(session.cwd || '~', session.host || 'local') !== key || session.host !== 'local') continue
        try {
          const legacy = JSON.parse(localStorage.getItem(`agentboard.viewer.${session.id}`) || 'null')
          for (const tab of legacy?.tabs || []) if (!legacyTabs.some(t => t.id === tab.id)) legacyTabs.push(tab)
        } catch {}
      }
      saved = {tabs: legacyTabs, activeTabId: legacyTabs[0]?.id}
    }
    // Every device opens the workspace's shared tabs; tabs kept here before
    // sharing start the shared list when it has none yet.
    const shared = state._sharedTabs[key]
    const terminal = (id: string, sessionId?: string): ViewerTab | null => {
      const session = sessionId ? get().sessions[sessionId] : undefined
      if (!session || get().hiddenSessions.includes(completionKey(session)) || workspaceId(session.cwd || '~', session.host || 'local') !== key) return null
      return {id, path: id, name: sessionLabel(session, get().titles), type: 'terminal', content: '', lang: '', sessionId}
    }
    let onHub = false
    try { onHub = JSON.parse(key)[0] === 'local' } catch { /* not a workspace key */ }
    const restored: ViewerTab[] = []
    for (const tab of shared ? shared.map(tabFromShared) : saved.tabs || []) {
      if (tab.type === 'terminal') {
        const open = terminal(tab.id, tab.sessionId || tab.id.slice('terminal:'.length))
        if (open) restored.push(open)
        continue
      }
      if (tab.type === 'browser') {
        const history=(tab.browser?.history||[]).map(browserUrl).filter((url):url is string=>!!url).slice(-50)
        const index=Math.max(-1,Math.min(history.length-1,tab.browser?.index??history.length-1))
        restored.push({...tab,content:'',browser:{history,index}});continue
      }
      // Files are read from the hub's disk, so a remote workspace has none.
      if (!onHub || tab.type === 'diff' || tab.id.startsWith('log:')) continue
      if (tab.type === 'pdf' || tab.type === 'image') { restored.push({...tab, content: tab.content || ''}); continue }
      if (readsFile(tab)) restored.push(shared ? rememberedView(key, tab) : {...tab, content: '', pending: true})
    }
    if (!shared && get()._sessionViewReady)
      publishSessionView({action: 'tab-seed', key, tabs: restored.map(sharedTab).filter(Boolean)}, key)
    set(current => {
      const latest = current._viewerState[key]
      const latestTabs = latest?.tabs || []
      const tabs = [...restored.map(t => latestTabs.find(n => n.id === t.id) || t), ...latestTabs.filter(t => !restored.some(r => r.id === t.id))].filter(t => {
        if(t.type !== 'terminal' || !t.sessionId)return true
        const session=current.sessions[t.sessionId]
        return !!session && !current.hiddenSessions.includes(completionKey(session))
      })
      // This device's last tab here, unless it is continuing another device's.
      const choices = [handoff.get(key), latest === baseline ? saved?.activeTabId : latest?.activeTabId, current._sharedSelected[key]]
      handoff.delete(key)
      const activeTabId = choices.find(id => id && tabs.some(t => t.id === id)) || tabs[0]?.id || null
      const active = tabs.find(t => t.id === activeTabId)
      const vs = { tabs, activeTabId }
      persistViewer(key, vs)
      return { _viewerState: {...current._viewerState, [key]: vs}, _restoredWorkspaces: {...current._restoredWorkspaces, [key]: true},
        ...(viewerKey(current) === key && active?.type === 'terminal' && active.sessionId ? {activeId: active.sessionId} : {}) }
    })
    restoringViewers.delete(key)
    if(get()._sessionOrders[key]?.length)get().ensureSessionTabs(key)
    // The workspace shows at once; each file's text follows from disk.
    await Promise.all((get()._viewerState[key]?.tabs || []).filter(t => t.pending).map(t => readTab(key, t)))
  },

  ensureSessionTabs: (key) => set(state => {
    const current = state._viewerState[key] || {tabs:[],activeTabId:null}
    const tabs = current.tabs.filter(tab => !tab.sessionId || (state.sessions[tab.sessionId] && !state.hiddenSessions.includes(completionKey(state.sessions[tab.sessionId]))))
    const missing = Object.values(state.sessions).filter(session => !state.hiddenSessions.includes(completionKey(session)) && workspaceId(session.cwd || '~', session.host || 'local') === key && !tabs.some(tab => tab.sessionId === session.id))
    const order=state._sessionOrders[key]||[]
    if (!missing.length && tabs.length === current.tabs.length && !order.length) return {}
    const added: ViewerTab[] = missing.map(session => ({id:`terminal:${session.id}`,path:`terminal:${session.id}`,name:sessionLabel(session,state.titles),type:'terminal',content:'',lang:'',sessionId:session.id}))
    const nextTabs = [...tabs,...added]
    const terminals=nextTabs.filter(t=>t.type==='terminal').sort((a,b)=>{
      const rank=(t:ViewerTab)=>{const session=state.sessions[t.sessionId||''];const i=session?order.indexOf(completionKey(session)):-1;return i<0?Number.MAX_SAFE_INTEGER:i}
      return rank(a)-rank(b)
    })
    let ti=0;for(let i=0;i<nextTabs.length;i++)if(nextTabs[i].type==='terminal')nextTabs[i]=terminals[ti++]
    if(nextTabs.length===current.tabs.length&&nextTabs.every((t,i)=>t===current.tabs[i]))return {}
    const next = {tabs:nextTabs,activeTabId:nextTabs.some(t=>t.id===current.activeTabId)?current.activeTabId:nextTabs[0]?.id||null}
    persistViewer(key,next)
    return {_viewerState:{...state._viewerState,[key]:next}}
  }),

  updateTabView: (id, view, key) => set(state => {
    const owner = key || viewerKey(state), current = state._viewerState[owner]
    if (!current?.tabs.some(t => t.id === id)) return {}
    const next = {...current, tabs: current.tabs.map(t => t.id === id ? {...t, viewState: {...t.viewState, ...view}} : t)}
    const updated = next.tabs.find(t => t.id === id)!
    if (updated.type !== 'terminal') { try { localStorage.setItem(`agentboard.fileView.${owner}:${updated.path}`, JSON.stringify(updated.viewState)) } catch {} }
    persistViewer(owner, next)
    return {_viewerState: {...state._viewerState, [owner]: next}}
  }),
  reorderTab: (id, target, after = false) => set(state => {
    const key = viewerKey(state), current = state._viewerState[key]
    const item = current?.tabs.find(t => t.id === id)
    if (!item || id === target || !current.tabs.some(t => t.id === target)) return {}
    const tabs = current.tabs.filter(t => t.id !== id)
    tabs.splice(tabs.findIndex(t => t.id === target) + (after ? 1 : 0), 0, item)
    const order=tabs.filter(t=>t.type==='terminal'&&t.sessionId&&state.sessions[t.sessionId]).map(t=>completionKey(state.sessions[t.sessionId!]))
    publishSessionView({action:'order',key,items:order})
    publishSessionView({action:'tab-order',key,items:tabs.filter(t=>t.type==='terminal'||isShared(t)).map(t=>t.id)},key)
    const next = {...current, tabs}; persistViewer(key, next)
    return {_viewerState: {...state._viewerState, [key]: next}}
  }),

  setActiveTab: (id) => {
    const { _viewerState } = get()
    const activeId = viewerKey(get())
    const cur = _viewerState[activeId] || { tabs: [], activeTabId: null }
    const nextVs = { ...cur, activeTabId: id }
    set({ _viewerState: { ..._viewerState, [activeId]: nextVs } })
    persistViewer(activeId, nextVs)
    if (cur.activeTabId !== id) publishSelection(activeId, id)
  },

  removeSession: (id) => {
    const state = get()
    const { [id]: _, ...rest } = state.sessions
    const unread = state.unreadCompletions.filter(key => !state.sessions[id] || key !== completionKey(state.sessions[id]))
    const updates: Partial<AppState> = { sessions: rest, unreadCompletions: unread }
    if (state.activeId === id) {
      const ids = Object.keys(rest).filter(id => rest[id].cwd === state.workspaceCwd && (rest[id].host || 'local') === state.workspaceHost)
      updates.activeId = ids.length > 0 ? ids[0] : null
    }
    set(updates)
  },

  setSessions: (sessions) => {
    const state = get(), unread: string[] = []
    const hidden = new Set(state.hiddenSessions)
    const map: Record<string, Session> = {}
    for (const s of sessions) {
      map[s.id] = { ...s, host: s.host || 'local', online: s.online !== false }
      const previous=state.sessions[s.id]
      if(previous && !previous.sessionName && hidden.has(completionKey(previous)))hidden.add(completionKey(map[s.id]))
      if (s.completionUnread) unread.push(completionKey(map[s.id]))
    }
    // A missing remote host is disconnected, not a terminated process.
    if (state._sessionStateRevision < 0) for (const s of Object.values(state.sessions)) if (s.host !== 'local' && !map[s.id]) map[s.id] = {...s, online:false}
    persistList('agentboard.hiddenSessions', [...hidden])
    set({ sessions: map, hiddenSessions:[...hidden], unreadCompletions: [...unread], ...(state.activeId && !map[state.activeId] ? {activeId: Object.values(map).find(s=>s.cwd===state.workspaceCwd && s.host===state.workspaceHost && !state.hiddenSessions.includes(completionKey(s)))?.id || null} : {}) })
  },

  handleMessage: (msg) => {
    const state = get()

    // Once synchronized, only versioned hub snapshots may set status. Legacy
    // frames remain on the wire for older clients, but cannot roll us back.
    if (state._sessionStateRevision >= 0 && ['sessions', 'host-connection', 'status', 'aiState', 'info', 'cwd', 'activity', 'removed'].includes(msg.type)) return
    if (state._sessionStateRevision >= 0 && msg.type === 'spawned') {
      if (msg.reqId) {
        // The spawn dialog may select the new session immediately when this
        // resolves. Wait until the authoritative inventory contains it.
        if (state.sessions[msg.id]) set({_spawnReqs: {...state._spawnReqs, [msg.reqId]: msg.id}})
        else set({_pendingSpawnReqs: {...state._pendingSpawnReqs, [msg.reqId]: msg.id}})
      }
      return
    }

    switch (msg.type) {
      case 'session-state':
        state.applySessionState(msg)
        break
      case 'session-view':
        state.applySessionView(msg)
        break
      case 'sessions':
        state.setSessions(msg.sessions)
        break
      case 'host-connection':
        set({sessions: Object.fromEntries(Object.entries(state.sessions).map(([id,s]) => [id, s.host === msg.host ? {...s,online:msg.online} : s]))})
        break
      case 'spawned': {
        const previous=state.sessions[msg.id]
        const hidden=new Set(state.hiddenSessions)
        if(previous && !previous.sessionName && hidden.has(completionKey(previous))) {
          hidden.add(completionKey({...previous, sessionName:msg.sessionName, cwd:msg.cwd, host:msg.host||'local'}))
          persistList('agentboard.hiddenSessions',[...hidden])
        }
        set({
          hiddenSessions:[...hidden],
          sessions: {
            ...state.sessions,
            [msg.id]: {
              id: msg.id,
              sessionName: msg.sessionName,
              cwd: msg.cwd,
              cmd: msg.cmd,
              status: msg.status as Session['status'],
              aiState: state.sessions[msg.id]?.aiState || null,
              process: state.sessions[msg.id]?.process || '',
              createdAt: state.sessions[msg.id]?.createdAt || 0,
              memKB: state.sessions[msg.id]?.memKB || 0,
              completionId: state.sessions[msg.id]?.completionId,
              autoTitle: state.sessions[msg.id]?.autoTitle,
              lastActivityAt: state.sessions[msg.id]?.lastActivityAt,
              online: true,
              host: msg.host || 'local',
              hostLabel: msg.hostLabel,
            },
          },
          ...(msg.reqId ? { _spawnReqs: { ...state._spawnReqs, [msg.reqId]: msg.id } } : {}),
        })
        break
      }

      case 'spawn-error':
        useToasts.getState().push(`세션 생성 실패${msg.hostLabel ? ` (${msg.hostLabel})` : ''}: ${msg.error}`)
        break

      case 'removed': {
        if (!state.sessions[msg.id]) break
        const { [msg.id]: _, ...rest } = state.sessions
        const unread = state.unreadCompletions.filter(key => key !== completionKey(state.sessions[msg.id]))
        const updates: Partial<AppState> = { sessions: rest, unreadCompletions: unread }
        if (state.activeId === msg.id) {
          const ids = Object.keys(rest).filter(id => rest[id].cwd === state.workspaceCwd && (rest[id].host || 'local') === state.workspaceHost)
          updates.activeId = ids.length > 0 ? ids[0] : null
        }
        set(updates)
        break
      }

      case 'status': {
        const s = state.sessions[msg.id]
        if (!s) break
        const updated = { ...s, status: msg.status as Session['status'] }
        if (msg.status === 'completed' || msg.status === 'stopped') updated.aiState = null

        set({
          sessions: { ...state.sessions, [msg.id]: updated },
        })
        break
      }

      case 'cwd': {
        const s = state.sessions[msg.id]
        if (s) set({ sessions: { ...state.sessions, [msg.id]: { ...s, cwd: msg.cwd } } })
        break
      }

      case 'aiState': {
        const s = state.sessions[msg.id]
        if (!s) break
        set({
          sessions: { ...state.sessions, [msg.id]: { ...s, aiState: msg.state, completionId: msg.completionId ?? s.completionId } },
        })
        break
      }

      case 'activity': {
        const s = state.sessions[msg.id]
        if (s) set({sessions: {...state.sessions, [msg.id]: {...s, lastActivityAt: msg.lastActivityAt}}})
        break
      }

      case 'info': {
        const s = state.sessions[msg.id]
        if (s) set({
          sessions: {
            ...state.sessions,
            [msg.id]: {
              ...s, process: msg.process, createdAt: msg.createdAt, memKB: msg.memKB,
              altScreen: msg.altScreen ?? s.altScreen,
              autoTitle: msg.autoTitle ?? s.autoTitle,
            },
          },
        })
        break
      }

      case 'title':
        set({ titles: { ...state.titles, [msg.id]: msg.title } })
        break

      case 'titles':
        set({ titles: { ...state.titles, ...msg.titles } })
        break

      case 'tunnel':
        set({ tunnelUrl: msg.url })
        break
    }
  },

  effectiveState: (id) => {
    const state = get()
    const s = state.sessions[id]
    if (!s) return null
    if (state.connection !== 'online' || s.online === false) return 'disconnected'
    if (s.status === 'stopped') return 'stopped'
    if (s.status === 'completed') return 'completed'

    // A completed turn is an unread event, not a temporary process state.
    return s.aiState || 'running'
  },
}))
