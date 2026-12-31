import {kindOfTab} from '../../fileKinds'
import {sessionTip, useProgressShown} from '../../sessionProgress'
import {sessionStatus} from '../../sessionStatus'
import {sessionLabel, useStore, type ViewerTab} from '../../store'
import {AgentIcon} from '../AgentIcon'
import {KindMark} from '../KindMark'
import {fromWorkspace} from '../Terminal/fileNames'
import {WorkbenchIcon} from '../WorkbenchIcon'

export const isFile = (tab: ViewerTab) => tab.type !== 'terminal'

/** What a tab says of itself, the same in a pane's strip, its list and a phone's tab row. */
export function useTabLook() {
  const sessions = useStore(s => s.sessions), connection = useStore(s => s.connection), effectiveState = useStore(s => s.effectiveState)
  const progress = useStore(s => s.progress), progressShown = useProgressShown(s => s.shown)
  const cwd = useStore(s => s.workspaceCwd)
  const title = (tab: ViewerTab) => tab.type === 'terminal' && tab.sessionId && sessions[tab.sessionId] ? sessionLabel(sessions[tab.sessionId]) : tab.name
  const detail = (tab: ViewerTab) => tab.type === 'terminal' && tab.sessionId ? sessions[tab.sessionId]?.sessionName || '터미널 세션' : tab.path
  return {
    title, detail,
    // In a list the name stands whole, so its line below says only the folder, from the workspace.
    place: (tab: ViewerTab) => isFile(tab) ? fromWorkspace(tab.path, cwd || '').split('/').slice(0, -1).join('/') : detail(tab),
    activity: (tab: ViewerTab) => tab.type === 'terminal' && tab.sessionId
      ? sessionStatus(sessions[tab.sessionId], connection === 'online' ? effectiveState(tab.sessionId) : 'disconnected') : null,
    tip: (tab: ViewerTab, state: string) => tab.sessionId && sessions[tab.sessionId]
      ? sessionTip(sessions[tab.sessionId], effectiveState(tab.sessionId), progress[tab.sessionId], state, progressShown) : `${title(tab)}\n${detail(tab)}`,
    icon: (tab: ViewerTab) => tab.type === 'terminal'
      ? <><AgentIcon session={sessions[tab.sessionId || '']}/><span className="tab-terminal-fallback" aria-hidden="true"><WorkbenchIcon name="terminal" /></span></>
      : <KindMark kind={kindOfTab(tab)}/>,
  }
}
