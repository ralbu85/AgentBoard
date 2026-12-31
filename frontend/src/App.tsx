import { useEffect, useState } from 'react'
import { api } from './api'
import { useStore, viewerKey, workspaceEntries, completionKey } from './store'
import { initWs, terminalHandlers } from './ws'
import { Login } from './components/Login'
import { Toaster } from './components/Toaster'
import { SessionMenu } from './components/SessionMenu'
import { HoverTip } from './components/HoverTip'
import { Slide } from './components/Slide'
import { installReadAhead } from './readAhead'
import { Header } from './components/Header'
import { ExplorerColumn } from './components/Sidebar/ExplorerColumn'
import { onFolder } from './components/Viewer/openFile'
import { Sidebar } from './components/Sidebar/Sidebar'
import { DesktopSplitLayout } from './components/Viewer/DesktopSplitLayout'
import * as TM from './components/Terminal/TerminalManager'
import { isSidebarKey } from './components/Terminal/clipboard'
import { WorkbenchIcon } from './components/WorkbenchIcon'

const isDesktop = () => window.innerWidth > 768

/** A column's width as last dragged on this device. */
function useWidth(column: string, initial: number) {
  const key = `agentboard.width.${column}`
  const [width, setWidth] = useState(() => Number(localStorage.getItem(key)) || initial)
  useEffect(() => { try { localStorage.setItem(key, String(width)) } catch { /* the width holds for this page */ } }, [key, width])
  return [width, setWidth] as const
}

const EXPLORER_HIDDEN = 'agentboard.explorer.hidden'

export function App() {
  const [authed, setAuthed] = useState<boolean | null>(null)
  const [loadingMsg, setLoadingMsg] = useState('Connecting...')
  const [sidebarOpen, setSidebarOpen] = useState(window.innerWidth > 768)
  const [sidebarWidth, setSidebarWidth] = useWidth('sidebar', 280)
  const [explorerWidth, setExplorerWidth] = useWidth('explorer', 280)
  const [explorerOpen, setExplorerOpen] = useState(() => isDesktop() && !localStorage.getItem(EXPLORER_HIDDEN))
  const showExplorer = (show: boolean) => {   // on a desktop it stays as it was left
    localStorage.setItem(EXPLORER_HIDDEN, show ? '' : '1')
    setExplorerOpen(show)
  }
  const [desktop, setDesktop] = useState(isDesktop)
  const workspaceKey = useStore(viewerKey)
  useEffect(() => {
    let previousDesktop = isDesktop()
    const resize = () => {
      const next = isDesktop()
      if (previousDesktop && !next) { setSidebarOpen(false); setExplorerOpen(false) }
      previousDesktop = next
      setDesktop(next)
    }
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(installReadAhead, [])
  // A folder named in a conversation shows in the explorer, opened if it was closed.
  useEffect(() => onFolder(() => setExplorerOpen(true)), [])
  const anyDirty = useStore(s => Object.values(s._viewerState).some(v => v.tabs.some(t => t.dirty)))
  useEffect(() => {
    if (!anyDirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [anyDirty])

  // Re-open the files that were open in this workspace (read fresh from disk).
  useEffect(() => { if (authed) useStore.getState().restoreViewerTabs(workspaceKey) }, [workspaceKey, authed])

  useEffect(() => {
    setLoadingMsg('Loading sessions...')
    api.sessionState()
      .then(async(snapshot) => {
        setLoadingMsg(`${snapshot.sessions.length} sessions loaded`)
        useStore.getState().applySessionState(snapshot)
        useStore.getState().loadProfiles()
        try{
          const view=await api.changeSessionView({action:'seed',items:useStore.getState().hiddenSessions})
          if(view.ok!==false)useStore.getState().applySessionView(view)
        }catch{/* Existing local tabs remain usable when sync is unavailable. */}
        setAuthed(true)
      })
      .catch(() => setAuthed(false))
  }, [])

  useEffect(() => {
    if (!authed) return

    terminalHandlers.onConnect = TM.refreshViewports
    terminalHandlers.onSnapshot = TM.writeSnapshot
    terminalHandlers.onScreen = TM.writeScreen
    terminalHandlers.onStream = TM.writeStream

    initWs()

    const state = useStore.getState()
    const entries = workspaceEntries(state)
    const ids = entries.flatMap(e => e.ids)
    let remembered: string[] = []
    try { remembered = JSON.parse(localStorage.getItem('agentboard.lastWorkspace') || '[]') } catch {}
    const previous = entries.find(e => e.host === remembered[0] && e.cwd === remembered[1])
    if (state.continueElsewhere()) {
      // Opened where another device was last working.
    } else if (previous) {
      state.setWorkspace(previous.cwd, previous.host)
      useStore.setState({activeId: previous.ids[0] || null})
    } else if (!state.activeId && ids.length > 0) {
      state.setActive(ids[0])  // TerminalPane's effect notifies + snapshots
    } else if (!state.workspaceCwd && entries.length) {
      state.setWorkspace(entries[0].cwd, entries[0].host)
    }

    const onKey = (e: KeyboardEvent) => {
      if (isSidebarKey(e)) {
        e.preventDefault()
        setSidebarOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)

    // Open a session from a notification click (?session=<id> or SW message).
    const openSession = (id: string) => {
      if (!id) return
      const tryOpen = () => {
        if (useStore.getState().sessions[id]) {
          useStore.getState().setActive(id)  // effect notifies + snapshots
          return true
        }
        return false
      }
      if (!tryOpen()) {
        const t = setInterval(() => { if (tryOpen()) clearInterval(t) }, 200)
        setTimeout(() => clearInterval(t), 5000)
      }
    }
    const initial = new URLSearchParams(location.search).get('session')
    if (initial) {
      const session=useStore.getState().sessions[initial]
      if (!session || !useStore.getState().hiddenSessions.includes(completionKey(session))) openSession(initial)
      const url=new URL(location.href);url.searchParams.delete('session')
      history.replaceState(history.state,'',url)
    }
    const onSwMsg = (e: MessageEvent) => {
      if (e.data?.type === 'open-session' && e.data.url) {
        const sid = new URL(e.data.url, location.origin).searchParams.get('session')
        if (sid) openSession(sid)
      }
    }
    navigator.serviceWorker?.addEventListener('message', onSwMsg)

    // Coming back to this device (phone unlocked, window shown again) continues
    // on the tab picked on another device meanwhile. Two windows both in view
    // never pull each other along: only a pick made while this one was hidden counts.
    let hiddenAt: number | null = null, waiting = 0, stopWaiting = () => {}
    const resume = () => {
      stopWaiting()
      if (document.visibilityState === 'hidden') { hiddenAt ??= useStore.getState()._sessionViewRevision; return }
      if (hiddenAt === null) return
      const since = hiddenAt
      hiddenAt = null
      if (useStore.getState().continueElsewhere(since)) return
      // The pick may arrive with the view the socket asks for on waking.
      const unsubscribe = useStore.subscribe((s, prev) => {
        if (s._sharedLast !== prev._sharedLast && s.continueElsewhere(since)) stopWaiting()
      })
      stopWaiting = () => { unsubscribe(); window.clearTimeout(waiting); stopWaiting = () => {} }
      waiting = window.setTimeout(stopWaiting, 10000)
    }
    document.addEventListener('visibilitychange', resume)

    return () => {
      window.removeEventListener('keydown', onKey)
      navigator.serviceWorker?.removeEventListener('message', onSwMsg)
      document.removeEventListener('visibilitychange', resume)
      stopWaiting()
    }
  }, [authed])

  if (authed === null) return (
    <div className="login-screen">
      <div className="loading-splash">
        <div className="spinner" />
        <span className="loading-text">{loadingMsg}</span>
      </div>
    </div>
  )
  if (!authed) return <Login onLogin={() => {
    setLoadingMsg('Loading sessions...')
    api.sessionState().then((snapshot) => {
      setLoadingMsg(`${snapshot.sessions.length} sessions loaded`)
      useStore.getState().applySessionState(snapshot)
      setAuthed(true)
    })
  }} />

  return (
    <div className="app">
      <Toaster />
      <SessionMenu />
      <HoverTip />
      <Header onToggleSidebar={() => { setSidebarOpen((v) => !v); if (!desktop) setExplorerOpen(false) }} />
      <div className="workspace">
        <Sidebar visible={sidebarOpen} onClose={() => setSidebarOpen(false)} width={sidebarWidth} desktop={desktop} />
        {sidebarOpen && desktop && (
          <div
            className="sidebar-resizer"
            onMouseDown={(e) => {
              e.preventDefault()
              const startX = e.clientX
              const startW = sidebarWidth
              const onMove = (ev: MouseEvent) => setSidebarWidth(Math.min(420, Math.max(240, startW + ev.clientX - startX)))
              const onUp = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); document.body.style.cursor = '' }
              document.body.style.cursor = 'col-resize'
              document.addEventListener('mousemove', onMove)
              document.addEventListener('mouseup', onUp)
            }}
          />
        )}
        {desktop && (explorerOpen ? <>
          <ExplorerColumn width={explorerWidth} onClose={() => showExplorer(false)} />
          <div className="sidebar-resizer" title="파일 탐색기 너비 조절" onMouseDown={e => {
            e.preventDefault()
            const startX = e.clientX, startW = explorerWidth
            const move = (ev: MouseEvent) => setExplorerWidth(Math.min(640, Math.max(180, startW + ev.clientX - startX)))
            const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.style.cursor = '' }
            document.body.style.cursor = 'col-resize'
            document.addEventListener('mousemove', move); document.addEventListener('mouseup', up)
          }} />
        </> : <button className="explorer-reopen" onClick={() => showExplorer(true)} title="파일 칸 보이기"><WorkbenchIcon name="folder" />파일</button>)}
        {!desktop && <>
          <button className="mobile-files-toggle" onClick={() => setExplorerOpen(true)} aria-label="파일 칸 열기" title="파일"><WorkbenchIcon name="folder" /></button>
          <Slide open={explorerOpen} from="left" label="파일" onClose={() => setExplorerOpen(false)}><ExplorerColumn onClose={() => setExplorerOpen(false)} /></Slide>
        </>}
        <main className="main-area">
          <DesktopSplitLayout />
        </main>
      </div>
    </div>
  )
}
