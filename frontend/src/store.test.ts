import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { useStore, viewerKey, workspaceEntries, workspaceId, completionKey, sessionLabel, type ViewerTab } from './store'

const tab: ViewerTab = { id: '/project/a.py', path: '/project/a.py', name: 'a.py', type: 'code', lang: 'python', content: 'original', version: 'v1' }
beforeEach(() => {
  localStorage.clear()
  useStore.setState({ _sessionStateRevision:-1,workspaceActivity:{},workspaceOrderBaseline:{},_sessionViewReady:false,_sessionViewRevision:-1,_sessionOrders:{}, connection: 'online', hiddenSessions: [], sessions: {}, activeId: null, workspaceCwd: '/project', workspaceHost: 'local', _viewerState: {}, _restoredWorkspaces: {}, _completedAt: {}, workspaceFolders: [], workspaceOrder: [], hiddenWorkspaces: [], unreadCompletions: [], _sharedTabs: {}, _sharedSelected: {}, _sharedLast: null })
})
describe('workspace files', () => {
  it('opens and edits without an agent session', () => {
    useStore.getState().openTab(tab)
    useStore.getState().updateTab(tab.id, 'edited')
    expect(useStore.getState()._viewerState[viewerKey(useStore.getState())].tabs[0]).toMatchObject({ content: 'edited', dirty: true })
  })
  it('shares tabs between sessions but isolates machines and folders', () => {
    const s = useStore.getState()
    s.upsertSession({ id: '1', cwd: '/project', cmd: 'bash' })
    s.upsertSession({ id: '2', cwd: '/project', cmd: 'codex' })
    s.upsertSession({ id: 'remote:1', cwd: '/project', cmd: 'bash', host: 'remote' })
    s.setActive('1'); s.openTab(tab)
    const localKey = viewerKey(useStore.getState())
    s.setActive('2')
    expect(viewerKey(useStore.getState())).toBe(localKey)
    s.setActive('remote:1')
    expect(viewerKey(useStore.getState())).not.toBe(localKey)
    s.setWorkspace('/another')
    expect(useStore.getState()._viewerState[viewerKey(useStore.getState())]).toBeUndefined()
  })
  it('finishes an asynchronous save in its original workspace and preserves later edits', () => {
    const s = useStore.getState()
    s.openTab(tab); s.updateTab(tab.id, 'sent to server')
    const key = viewerKey(useStore.getState())
    s.updateTab(tab.id, 'newer typing')
    s.setWorkspace('/other'); s.openTab(tab)
    s.markTabSaved(tab.id, 'sent to server', 'v2', key)
    expect(useStore.getState()._viewerState[key].tabs[0]).toMatchObject({ content: 'newer typing', dirty: true, version: 'v2' })
    expect(useStore.getState()._viewerState[viewerKey(useStore.getState())].tabs[0].version).toBe('v1')
  })
  it('does not resurrect legacy session tabs after the last workspace tab is closed', async () => {
    const s = useStore.getState()
    s.upsertSession({ id: '1', cwd: '/project', cmd: 'bash' })
    localStorage.setItem('agentboard.viewer.1', JSON.stringify({ tabs: [tab] }))
    s.openTab(tab)
    s.closeTab(tab.id)
    const key = viewerKey(useStore.getState())
    useStore.setState({ _viewerState: {} })
    await s.restoreViewerTabs(key)
    expect(useStore.getState()._viewerState[key]?.tabs || []).toEqual([])
  })
  it('does not flash completed over a new working state', () => {
    const s = useStore.getState()
    s.upsertSession({ id: '1', cwd: '/project', cmd: 'codex' })
    s.handleMessage({ type: 'aiState', id: '1', state: 'working' })
    s.handleMessage({ type: 'aiState', id: '1', state: 'idle' })
    s.handleMessage({ type: 'aiState', id: '1', state: 'working' })
    expect(s.effectiveState('1')).toBe('working')
  })
})

describe('workspace navigation', () => {
  it('keeps user order when sessions update, including identical paths on different hosts', () => {
    const s = useStore.getState()
    s.addWorkspaceFolder('/alpha'); s.addWorkspaceFolder('/beta')
    s.upsertSession({ id: 'remote:1', cwd: '/alpha', cmd: 'bash', host: 'remote' })
    s.reorderWorkspace(workspaceId('/beta'), workspaceId('/alpha'))
    s.upsertSession({ id: '1', cwd: '/alpha', cmd: 'codex' })
    expect(workspaceEntries(useStore.getState()).map(e => e.key)).toEqual([
      workspaceId('/beta'), workspaceId('/alpha'), workspaceId('/alpha', 'remote'),
    ])
    expect(JSON.parse(localStorage.getItem('agentboard.workspaceOrder')!)[0]).toBe(workspaceId('/beta'))
  })
  it('removes a workspace with live sessions without removing the sessions or drafts', () => {
    const s = useStore.getState()
    s.addWorkspaceFolder('/another')
    s.upsertSession({ id: '1', cwd: '/project', cmd: 'codex' }); s.setActive('1')
    s.openTab(tab); s.updateTab(tab.id, 'unsaved')
    s.removeWorkspaceFolder('/project')
    expect(workspaceEntries(useStore.getState()).map(e => e.cwd)).toEqual(['/another'])
    expect(useStore.getState().sessions['1'].status).toBe('running')
    expect(useStore.getState()._viewerState[workspaceId('/project')].tabs.find(t => t.id === tab.id)?.content).toBe('unsaved')
    expect(useStore.getState().workspaceCwd).toBe('/another')
    expect(useStore.getState().activeId).toBeNull()
    s.upsertSession({ id: '2', cwd: '/project', cmd: 'bash' })
    expect(workspaceEntries(useStore.getState()).map(e => e.cwd)).toEqual(['/another'])
    s.restoreWorkspace(workspaceId('/project'))
    expect(workspaceEntries(useStore.getState()).find(e => e.cwd === '/project')?.ids).toEqual(['1','2'])
  })
  it('can restore an empty remote workspace after its session is gone', () => {
    const s = useStore.getState()
    s.upsertSession({ id: 'remote:1', cwd: '/project', cmd: 'bash', host: 'remote' })
    s.removeWorkspaceFolder('/project', 'remote')
    s.removeSession('remote:1')
    s.restoreWorkspace(workspaceId('/project', 'remote'))
    expect(workspaceEntries(useStore.getState())).toMatchObject([{ cwd: '/project', host: 'remote', ids: [] }])
  })
  it('clears selection when removing the last workspace and can reopen its session', () => {
    const s = useStore.getState()
    s.upsertSession({ id: '1', cwd: '/project', cmd: 'codex' }); s.setActive('1')
    s.removeWorkspaceFolder('/project')
    expect(useStore.getState().workspaceCwd).toBeNull()
    expect(workspaceEntries(useStore.getState())).toHaveLength(0)
    s.setActive('1')
    expect(workspaceEntries(useStore.getState())).toHaveLength(1)
    expect(useStore.getState().hiddenWorkspaces).toEqual([])
  })
})

describe('workbench persistence', () => {
  it('restores reordered file and terminal tabs, active file and reading position', async () => {
    const s = useStore.getState()
    s.upsertSession({id: '1', cwd: '/project', cmd: 'codex'})
    s.setActive('1'); s.openTab(tab)
    const key = viewerKey(useStore.getState())
    s.updateTabView(tab.id, {editorScroll: 780, cursor: 6})
    s.reorderTab(tab.id, 'terminal:1')
    vi.spyOn(api, 'readFile').mockResolvedValue({content: 'fresh content', version: 'v2'} as any)
    useStore.setState({_viewerState: {}, _restoredWorkspaces: {}})
    await s.restoreViewerTabs(key)
    const restored = useStore.getState()._viewerState[key]
    expect(restored.tabs.map(t => t.id)).toEqual([tab.id, 'terminal:1'])
    expect(restored.activeTabId).toBe(tab.id)
    expect(restored.tabs[0]).toMatchObject({content: 'fresh content', viewState: {editorScroll: 780, cursor: 6}})
    s.closeTab('terminal:1')
    expect(useStore.getState().sessions['1']).toBeDefined()
    expect(useStore.getState().hiddenSessions).toContain(completionKey(useStore.getState().sessions['1']))
    expect(useStore.getState()._viewerState[key].tabs.some(t=>t.id==='terminal:1')).toBe(false)
    expect(JSON.parse(localStorage.getItem('agentboard.hiddenSessions')!)).toEqual(useStore.getState().hiddenSessions)
    s.setActive('1')
    expect(useStore.getState().hiddenSessions).not.toContain(completionKey(useStore.getState().sessions['1']))
    expect(useStore.getState()._viewerState[key].tabs.some(t=>t.id==='terminal:1')).toBe(true)
    vi.restoreAllMocks()
  })
  it('keeps PDF position isolated between workspaces and accepts drops after a target', () => {
    const s = useStore.getState(); s.openTab({...tab, type: 'pdf'})
    const key = viewerKey(useStore.getState())
    s.setWorkspace('/other'); s.openTab(tab)
    s.updateTabView(tab.id, {page: 12, zoom: 1.5}, key)
    expect(useStore.getState()._viewerState[key].tabs[0].viewState).toEqual({page:12, zoom:1.5})
    expect(useStore.getState()._viewerState[viewerKey(useStore.getState())].tabs[0].viewState).toBeUndefined()
    s.addWorkspaceFolder('/alpha'); s.addWorkspaceFolder('/beta')
    s.reorderWorkspace(workspaceId('/alpha'), workspaceId('/beta'), true)
    expect(workspaceEntries(useStore.getState()).map(e => e.cwd)).toEqual(['/beta','/alpha'])
  })
})

it('remembers file position after closing and reopening the tab', () => {
  const s = useStore.getState()
  s.openTab(tab); s.updateTabView(tab.id, {editorScroll: 900, cursor: 4}); s.closeTab(tab.id)
  s.openTab(tab)
  expect(useStore.getState()._viewerState[viewerKey(useStore.getState())].tabs[0].viewState).toEqual({editorScroll:900, cursor:4})
})

it('uses agent titles instead of legacy numbered command labels', () => {
  const s = useStore.getState(); s.upsertSession({id:'1', cwd:'/project', cmd:'claude'})
  const session = {...useStore.getState().sessions['1'], autoTitle:'문서 구조 개선'}
  expect(sessionLabel(session, {'1':'claude #1'})).toBe('문서 구조 개선')
  expect(sessionLabel(session, {'1':'내가 지정한 제목'})).toBe('내가 지정한 제목')
  expect(sessionLabel({...session, autoTitle:''}, {})).toBe('claude · 제목 대기')
})

it('uses the shared task summary, preserving deliberate names and rejecting stale snapshots', () => {
  const s = useStore.getState(); s.upsertSession({id:'1', cwd:'/project', cmd:'codex'})
  const session = {...useStore.getState().sessions['1'], createdAt:10, autoTitle:'오래된 에이전트 제목', taskTitle:'입력창 단축키 개선'}
  s.applySessionState({type:'session-state', revision:2, sessions:[session]})
  expect(sessionLabel(useStore.getState().sessions['1'], {})).toBe('입력창 단축키 개선')
  expect(sessionLabel(session, {'1':'내가 지정한 이름'})).toBe('내가 지정한 이름')
  expect(sessionLabel(session, {'1':'codex #1'})).toBe('입력창 단축키 개선')
  s.applySessionState({type:'session-state', revision:1, sessions:[{...session, taskTitle:'이전 요청'}]})
  expect(sessionLabel(useStore.getState().sessions['1'], {})).toBe('입력창 단축키 개선')
})

it('ignores legacy raw prompt titles from an older server', () => {
  const s = useStore.getState(); s.upsertSession({id:'1', cwd:'/project', cmd:'codex'})
  const legacy = {...useStore.getState().sessions['1'], autoTitle:'모바일 출력 개선', requestTitle:'계속해'}
  expect(sessionLabel(legacy, {})).toBe('모바일 출력 개선')
})

it('moves workspaces for shared request/completion times but not clicks, output or acknowledgements', () => {
  const s = useStore.getState(), a = workspaceId('/a'), b = workspaceId('/b')
  s.upsertSession({id:'1',cwd:'/a',cmd:'codex'}); s.upsertSession({id:'2',cwd:'/b',cmd:'codex'})
  const sessions = Object.values(useStore.getState().sessions)
  s.applySessionState({type:'session-state',revision:1,sessions,workspaceActivity:{[a]:120,[b]:110}})
  const order = () => workspaceEntries(useStore.getState()).map(e=>e.key)
  expect(order()).toEqual([a,b])
  s.setActive('2')
  s.applySessionState({type:'session-state',revision:2,sessions:sessions.map(s=>({...s,lastActivityAt:999,completionUnread:false})),workspaceActivity:{[a]:120,[b]:110}})
  expect(order()).toEqual([a,b])
  s.applySessionState({type:'session-state',revision:3,sessions,workspaceActivity:{[a]:120,[b]:130}})
  expect(order()).toEqual([b,a])
  s.applySessionState({type:'session-state',revision:2,sessions,workspaceActivity:{[a]:120,[b]:110}})
  expect(order()).toEqual([b,a])
})

it('retains drag order until subsequent work and does not resurrect closed sessions', () => {
  const s = useStore.getState(), a = workspaceId('/a'), b = workspaceId('/b')
  s.upsertSession({id:'1',cwd:'/a',cmd:'codex'}); s.upsertSession({id:'2',cwd:'/b',cmd:'codex'})
  const sessions = Object.values(useStore.getState().sessions)
  s.applySessionState({type:'session-state',revision:1,sessions,workspaceActivity:{[a]:120,[b]:110}})
  s.reorderWorkspace(b,a)
  expect(workspaceEntries(useStore.getState()).map(e=>e.key)).toEqual([b,a])
  expect(JSON.parse(localStorage.getItem('agentboard.workspaceOrderBaseline')!)).toEqual({[a]:120,[b]:110})
  s.setSessionHidden('1',true)
  s.applySessionState({type:'session-state',revision:2,sessions,workspaceActivity:{[a]:130,[b]:110}})
  expect(workspaceEntries(useStore.getState()).map(e=>e.key)).toEqual([a,b])
  expect(workspaceEntries(useStore.getState())[0].ids).toEqual([])
  expect(useStore.getState().hiddenSessions).toContain(completionKey(sessions[0]))
})

it('prepares every workspace session as a separate tab without replacing the active file', () => {
  const s=useStore.getState()
  s.upsertSession({id:'1',cwd:'/project',cmd:'claude'})
  s.upsertSession({id:'2',cwd:'/project',cmd:'codex'})
  s.upsertSession({id:'3',cwd:'/other',cmd:'codex'})
  s.openTab(tab)
  const key=viewerKey(useStore.getState())
  s.ensureSessionTabs(key);s.ensureSessionTabs(key)
  expect(useStore.getState()._viewerState[key].tabs.map(t=>t.id)).toEqual([tab.id,'terminal:1','terminal:2'])
  expect(useStore.getState()._viewerState[key].activeTabId).toBe(tab.id)
})

it('keeps browser navigation and tabs isolated from files and other workspaces', async () => {
  const s=useStore.getState(), key=viewerKey(useStore.getState())
  s.openBrowser('example.com');s.openBrowser('https://example.com/')
  const view=useStore.getState()._viewerState[key], id=view.tabs[0].id
  expect(view.tabs).toHaveLength(1)
  s.navigateBrowser(id,'https://example.org/next',key)
  s.stepBrowser(id,-1,key)
  expect(useStore.getState()._viewerState[key].tabs[0].browser?.index).toBe(0)
  s.setWorkspace('/another');s.openBrowser('example.com')
  s.stepBrowser(id,1,key)
  expect(useStore.getState()._viewerState[key].tabs[0].browser?.index).toBe(1)
  const read=vi.spyOn(api,'readFile')
  useStore.setState({_viewerState:{},_restoredWorkspaces:{}})
  await s.restoreViewerTabs(key)
  expect(read).not.toHaveBeenCalled()
  expect(useStore.getState()._viewerState[key].tabs[0]).toMatchObject({id,type:'browser',browser:{history:['https://example.com/','https://example.org/next'],index:1}})
  vi.restoreAllMocks()
})
it('never opens a browser tab for executable URLs',()=>{
  const s=useStore.getState();s.openBrowser('javascript:alert(1)')
  expect(useStore.getState()._viewerState[viewerKey(useStore.getState())]).toBeUndefined()
})

describe('session lifecycle reliability', () => {
  it('keeps connection loss distinct from process exit and preserves working state', () => {
    const s=useStore.getState();s.upsertSession({id:'remote:1',host:'remote',cwd:'/project',cmd:'codex'})
    s.handleMessage({type:'aiState',id:'remote:1',state:'working'})
    s.handleMessage({type:'host-connection',host:'remote',online:false})
    expect(s.effectiveState('remote:1')).toBe('disconnected')
    expect(useStore.getState().sessions['remote:1'].status).toBe('running')
    expect(useStore.getState().unreadCompletions).toEqual([])
    s.handleMessage({type:'host-connection',host:'remote',online:true})
    expect(s.effectiveState('remote:1')).toBe('working')
    useStore.setState({connection:'offline'});expect(s.effectiveState('remote:1')).toBe('disconnected')
    useStore.setState({connection:'online'});expect(s.effectiveState('remote:1')).toBe('working')
  })
  it('hides and restores sessions without removing them or deleting document tabs', () => {
    const s=useStore.getState();s.upsertSession({id:'1',cwd:'/project',cmd:'codex'});s.setActive('1');s.openTab(tab)
    s.setSessionHidden('1',true);s.ensureSessionTabs(viewerKey(useStore.getState()))
    expect(workspaceEntries(useStore.getState()).flatMap(e=>e.ids)).not.toContain('1')
    expect(useStore.getState().sessions['1']).toBeDefined()
    expect(useStore.getState()._viewerState[viewerKey(useStore.getState())].tabs.map(t=>t.id)).toEqual([tab.id])
    s.setActive('1');expect(workspaceEntries(useStore.getState()).flatMap(e=>e.ids)).toContain('1')
    s.removeSession('1');s.ensureSessionTabs(viewerKey(useStore.getState()))
    expect(useStore.getState()._viewerState[viewerKey(useStore.getState())].tabs.map(t=>t.id)).toEqual([tab.id])
  })
})

it('persists the actual Chromium location in its owning workspace', () => {
  const s=useStore.getState();s.setWorkspace('/alpha');s.openBrowser('https://example.com/start')
  const key=viewerKey(useStore.getState()), id=useStore.getState()._viewerState[key].activeTabId!
  s.setWorkspace('/beta')
  s.syncBrowserLocation(id,'https://example.com/internal','Internal page',key)
  const saved=JSON.parse(localStorage.getItem(`agentboard.viewer.${key}`)!)
  expect(saved.tabs[0]).toMatchObject({id,name:'Internal page',browser:{history:['https://example.com/internal'],index:0}})
  expect(useStore.getState().workspaceCwd).toBe('/beta')
})

describe('closed session tabs stay closed',()=>{
  it('does not restore a terminal closed while a file read is pending',async()=>{
    const s=useStore.getState()
    s.upsertSession({id:'1',cwd:'/project',cmd:'codex'})
    s.setActive('1');s.openTab(tab)
    const key=viewerKey(useStore.getState())
    useStore.setState({_viewerState:{}})
    let finish!:(value:any)=>void
    const read=vi.spyOn(api,'readFile').mockImplementation(()=>new Promise(resolve=>{finish=resolve}))
    const restoring=s.restoreViewerTabs(key)
    // The workspace shows before its file's text arrives.
    expect(useStore.getState()._viewerState[key].tabs.find(t=>t.id===tab.id)).toMatchObject({pending:true})
    s.closeTab('terminal:1',key)
    finish({content:'restored',version:'v2'})
    await restoring
    s.ensureSessionTabs(key)
    expect(useStore.getState()._viewerState[key].tabs.map(t=>t.id)).toEqual([tab.id])
    expect(useStore.getState()._viewerState[key].tabs[0]).toMatchObject({content:'restored',version:'v2',disk:'restored',pending:false})
    expect(workspaceEntries(useStore.getState()).flatMap(e=>e.ids)).not.toContain('1')
    expect(useStore.getState().activeId).toBeNull()
    read.mockRestore()
  })
  it.each(['spawned','sessions'])('keeps a closed provisional session hidden after %s',kind=>{
    const s=useStore.getState()
    s.upsertSession({id:'1',cwd:'/project',cmd:'codex'});s.setActive('1')
    const key=viewerKey(useStore.getState())
    s.closeTab('terminal:1',key)
    if(kind==='spawned')s.handleMessage({type:'spawned',id:'1',sessionName:'term-1',cwd:'/project',cmd:'codex',status:'running'})
    else s.setSessions([{...useStore.getState().sessions['1'],sessionName:'term-1'}])
    s.ensureSessionTabs(key)
    expect(useStore.getState()._viewerState[key].tabs).toHaveLength(0)
    expect(workspaceEntries(useStore.getState()).flatMap(e=>e.ids)).not.toContain('1')
    s.setActive('1')
    expect(workspaceEntries(useStore.getState()).flatMap(e=>e.ids)).toContain('1')
    expect(useStore.getState()._viewerState[key].tabs.map(t=>t.id)).toEqual(['terminal:1'])
  })
  it('selects the same remaining terminal on both sides after closing the active one',()=>{
    const s=useStore.getState()
    for(const id of ['1','2']){s.upsertSession({id,cwd:'/project',cmd:'codex'});s.setActive(id)}
    const key=viewerKey(useStore.getState())
    s.closeTab('terminal:2',key)
    expect(useStore.getState().activeId).toBe('1')
    expect(useStore.getState()._viewerState[key].activeTabId).toBe('terminal:1')
  })
})

it('applies shared close, reopen and order without replacing file tabs or switching workspace',()=>{
  const s=useStore.getState()
  for(const id of ['1','2'])s.upsertSession({id,cwd:'/project',cmd:'codex'})
  s.setActive('1');s.ensureSessionTabs(viewerKey(useStore.getState()));s.openTab(tab)
  const key=viewerKey(useStore.getState()),one=completionKey(useStore.getState().sessions['1']),two=completionKey(useStore.getState().sessions['2'])
  s.applySessionView({revision:1,visibility:{[one]:true},orders:{}})
  expect(useStore.getState()._viewerState[key].tabs.map(t=>t.id)).toEqual(['terminal:2',tab.id])
  expect(workspaceEntries(useStore.getState()).flatMap(e=>e.ids)).not.toContain('1')
  s.applySessionView({revision:2,visibility:{[one]:false},orders:{[key]:[two,one]}})
  expect(useStore.getState()._viewerState[key].tabs.filter(t=>t.type==='terminal').map(t=>t.id)).toEqual(['terminal:2','terminal:1'])
  expect(useStore.getState()._viewerState[key].tabs.find(t=>t.id===tab.id)?.content).toBe('original')
  s.applySessionView({revision:1,visibility:{[one]:true},orders:{}})
  expect(useStore.getState().hiddenSessions).not.toContain(one)
})

describe('tabs shared between devices', () => {
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }
  const view = (revision: number, extra: object = {}) => ({revision, visibility: {}, orders: {}, ...extra})
  const share = () => {
    const sent: any[] = []
    vi.spyOn(api, 'changeSessionView').mockImplementation(async (body: any) => { sent.push(body); return {ok: false} })
    useStore.setState({_sessionViewReady: true, _sessionViewRevision: 0})
    return sent
  }
  const b: ViewerTab = {id: '/project/b.md', path: '/project/b.md', name: 'b.md', type: 'markdown', lang: '', content: 'b'}

  it('tells the other devices what this one opens, moves, picks and closes', async () => {
    const sent = share(), s = useStore.getState()
    s.upsertSession({id: '1', cwd: '/project', cmd: 'codex'}); s.setActive('1')
    const key = viewerKey(useStore.getState())
    useStore.setState({_restoredWorkspaces: {[key]: true}})
    s.openTab(tab); s.reorderTab(tab.id, 'terminal:1'); s.setActive('1'); s.closeTab(tab.id)
    await flush()
    expect(sent.map(c => c.action)).toEqual(['tab-select', 'tab-open', 'tab-select', 'order', 'tab-order', 'tab-select', 'tab-close'])
    expect(sent[1]).toEqual({action: 'tab-open', key, tab: {id: tab.id, type: 'code', path: tab.path, name: 'a.py', lang: 'python'}})
    expect(sent[4].items).toEqual([tab.id, 'terminal:1'])
    expect(typeof sent[0].device).toBe('string')
    vi.restoreAllMocks()
  })

  it('opens a workspace from the shared list at once, and starts the list from this device when there is none', async () => {
    const sent = share(), s = useStore.getState(), key = viewerKey(useStore.getState())
    s.upsertSession({id: '1', cwd: '/project', cmd: 'codex'})
    localStorage.setItem(`agentboard.viewer.${key}`, JSON.stringify({tabs: [tab]}))
    useStore.setState({_sharedTabs: {[key]: [{id: 'terminal:1', type: 'terminal'}, {id: b.id, type: 'markdown', path: b.path, name: 'b.md'}]}, _sharedSelected: {[key]: b.id}})
    vi.spyOn(api, 'readFile').mockResolvedValue({content: 'from disk', version: 'v9'} as any)
    await s.restoreViewerTabs(key)
    expect(useStore.getState()._viewerState[key]).toMatchObject({activeTabId: b.id, tabs: [{id: 'terminal:1'}, {id: b.id, content: 'from disk', version: 'v9', pending: false}]})
    const other = workspaceId('/other')
    localStorage.setItem(`agentboard.viewer.${other}`, JSON.stringify({tabs: [{...tab, id: '/other/x.py', path: '/other/x.py'}]}))
    await s.restoreViewerTabs(other)
    await flush()
    expect(sent).toEqual([{action: 'tab-seed', key: other, tabs: [{id: '/other/x.py', type: 'code', path: '/other/x.py', name: 'a.py', lang: 'python'}]}])
    vi.restoreAllMocks()
  })

  it('follows tabs opened and closed on another device without losing an edit or a tab it just opened', async () => {
    share()
    const s = useStore.getState(), key = viewerKey(useStore.getState())
    s.openTab(tab); s.openTab(b); s.setActiveTab(tab.id)
    useStore.setState({_restoredWorkspaces: {[key]: true}})
    await flush()
    vi.spyOn(api, 'readFile').mockResolvedValue({content: 'c from disk', version: 'v3'} as any)
    const c = {id: '/project/c.py', type: 'code' as const, path: '/project/c.py', name: 'c.py'}
    s.applySessionView(view(1, {tabs: {[key]: [{id: b.id, type: 'markdown', path: b.path, name: 'b.md'}, c]}}))
    await flush()
    // a.py was closed elsewhere: the tab beside it is shown; c.py opened elsewhere arrives with its text.
    expect(useStore.getState()._viewerState[key]).toMatchObject({activeTabId: b.id, tabs: [{id: b.id, content: 'b'}, {id: c.id, content: 'c from disk', pending: false}]})
    // Closed elsewhere while this device is still typing in it: it stays, and is shared again.
    s.updateTab(b.id, 'typing')
    const sent = share()
    s.applySessionView(view(2, {tabs: {[key]: [c]}}))
    await flush()
    expect(useStore.getState()._viewerState[key].tabs.map(t => t.id)).toEqual([b.id, c.id])
    expect(sent[0]).toMatchObject({action: 'tab-open', key, tab: {id: b.id}})
    // A list older than this device's own change doesn't take back the tab it just opened.
    let answer!: (value: any) => void
    vi.spyOn(api, 'changeSessionView').mockImplementation(() => new Promise(resolve => { answer = resolve }))
    s.openTab(tab)
    s.applySessionView(view(3, {tabs: {[key]: [c]}}))
    expect(useStore.getState()._viewerState[key].tabs.map(t => t.id)).toContain(tab.id)
    await flush()
    answer(view(4, {tabs: {[key]: [{id: b.id, type: 'markdown', path: b.path}, c, {id: tab.id, type: 'code', path: tab.path}]}}))
    await flush()
    expect(useStore.getState()._viewerState[key].tabs.map(t => t.id)).toEqual([b.id, c.id, tab.id])
    answer({ok: false})  // the pick that followed the open
    await flush()
    vi.restoreAllMocks()
  })

  it('continues on the tab picked last on another device, never on its own or an older pick', async () => {
    const sent = share(), s = useStore.getState()
    s.upsertSession({id: '1', cwd: '/project', cmd: 'codex'}); s.upsertSession({id: '2', cwd: '/other', cmd: 'codex'})
    s.setActive('1')
    await flush()
    const mine = sent[0].device, other = workspaceId('/other')
    s.applySessionView(view(5, {last: {key: other, id: 'terminal:2', revision: 5, device: mine}}))
    expect(s.continueElsewhere()).toBe(false)
    s.applySessionView(view(6, {last: {key: other, id: 'terminal:2', revision: 6, device: 'phone'}}))
    expect(s.continueElsewhere(6)).toBe(false)
    expect(s.continueElsewhere(5)).toBe(true)
    expect(useStore.getState()).toMatchObject({workspaceCwd: '/other', activeId: '2'})
    vi.restoreAllMocks()
  })

  it('adds the tabs this device kept to the shared ones once, at its first start', async () => {
    const sent: any[] = []
    vi.spyOn(api, 'changeSessionView').mockImplementation(async (body: any) => { sent.push(body); return {...view(2, {tabs: {}}), ok: true} as any })
    const here = workspaceId('/project'), remote = workspaceId('/far', 'office')
    localStorage.setItem(`agentboard.viewer.${here}`, JSON.stringify({tabs: [tab, {id: 'diff:1', path: 'diff:1', name: 'diff', type: 'diff'}]}))
    localStorage.setItem(`agentboard.viewer.${remote}`, JSON.stringify({tabs: [{id: '/far/x.md', path: '/far/x.md', name: 'x.md', type: 'markdown'},
      {id: 'browser:1', path: 'browser:1', name: 'page', type: 'browser', browser: {history: ['https://example.com/'], index: 0}}]}))
    localStorage.setItem('agentboard.viewer.3', JSON.stringify({tabs: [tab]}))
    s().applySessionView(view(1, {tabs: {[here]: [{id: b.id, type: 'markdown', path: b.path, name: 'b.md'}]}}))
    await flush()
    expect(sent.filter(c => c.action === 'tab-seed')).toEqual([
      {action: 'tab-seed', key: here, tabs: [{id: tab.id, type: 'code', path: tab.path, name: 'a.py', lang: 'python'}]},
      {action: 'tab-seed', key: remote, tabs: [{id: 'browser:1', type: 'browser', path: 'browser:1', name: 'page', lang: '', browser: {history: ['https://example.com/'], index: 0}}]}])
    expect(localStorage.getItem('agentboard.tabs.merged')).toBe('1')
    // Once is enough: the next start follows the shared list.
    sent.length = 0
    useStore.setState({_sessionViewReady: false, _sessionViewRevision: -1})
    s().applySessionView(view(3))
    await flush()
    expect(sent.filter(c => c.action === 'tab-seed')).toEqual([])
    vi.restoreAllMocks()
  })
  it('takes the workspace list from the server and adds folders only this device had', async () => {
    const sent = share()
    useStore.setState({_sessionViewReady: false, workspaceFolders: ['/mine']})
    const a = workspaceId('/a')
    s().applySessionView(view(1, {workspaces: {folders: ['/a'], order: [a], hidden: [], baseline: {[a]: 3}}}))
    await flush()
    expect(useStore.getState()).toMatchObject({workspaceFolders: ['/a'], workspaceOrder: [a], workspaceOrderBaseline: {[a]: 3}})
    expect(sent).toEqual([{action: 'workspace-seed', folders: ['/mine'], items: [], hiddenKeys: [], baseline: {}}])
    vi.restoreAllMocks()
  })
  const s = () => useStore.getState()
})
