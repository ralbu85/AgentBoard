import {useStore, viewerKey} from '../../store'
import {flushAllDocuments} from '../../documentFlush'
import {noteRequest} from '../Viewer/changeMarks'

/** When the reader asks an agent for something: a message from the input card,
 *  or Enter after text typed into its terminal or conversation (a lone Enter, a
 *  menu's digit or a one-key answer is not one). Documents waiting to be saved
 *  are saved now, for the agent to read, and the marks of what changed outside
 *  the workspace's tabs start again with the next write (changeMarks). */

const typed = new Map<string, number>()   // characters typed into a session since its last Enter
// Arrows and other keys, OSC strings, Alt+key (Claude Code's Shift+Enter is ESC CR).
const ESCAPE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[\s\S])/g

/** Told when the reader asks a session something: its conversation goes to its end and reads on. */
export const requestListeners = new Map<string, Set<() => void>>()

export function noteMessage(id: string) {
  void flushAllDocuments()
  requestListeners.get(id)?.forEach(listener => listener())
  const {sessions} = useStore.getState()
  if (sessions[id]) noteRequest(viewerKey({workspaceCwd: null, workspaceHost: '', activeId: id, sessions}))
}

/** Bytes sent to a session's terminal: Enter comes on its own, a line break inside a burst was pasted. */
export function noteKeys(id: string, data: string) {
  let n = typed.get(id) || 0
  if (data === '\r' || data === '\n') {
    if (n > 1) noteMessage(id)
    n = 0
  } else for (const ch of data.replace(ESCAPE, '')) {
    if (ch === '\x7f' || ch === '\b') n = Math.max(0, n - 1)
    else if (ch === '\x03' || ch === '\x15') n = 0
    else if (ch >= ' ' || ch === '\r' || ch === '\n') n++
  }
  typed.set(id, n)
}
