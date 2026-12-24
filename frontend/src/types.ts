import type { SharedView } from './sharedTabs'

export interface Session {
  id: string
  sessionName: string
  cwd: string
  cmd: string
  status: 'running' | 'stopped' | 'completed'
  aiState: string | null
  process: string
  createdAt: number
  memKB: number
  online?: boolean
  lastActivityAt?: number
  completionId?: string
  completionEvent?: string
  completionAt?: number
  completionUnread?: boolean
  autoTitle?: string
  taskTitle?: string
  titleSource?: 'native' | 'response' | ''
  altScreen?: boolean     // full-screen app (vim/TUI) active → no scrollback
  host: string            // 'local' for the hub's own machine, else the agent's host id
  hostLabel?: string      // human-friendly machine name
}

/** Its agent's last turn in a few words (backend/progress.py). */
export interface Progress {
  request?: string   // the reader's last request
  said?: string      // the opening line of what the agent said since
  doing?: string     // the run it is on, or waits to be allowed
  at?: string
}

export interface HostInfo {
  host: string
  label: string
  online: boolean
}

export interface SpawnProfile {
  id: string
  label: string
  icon: string
  command: string
  default?: boolean
}

export interface FileEntry {
  name: string
  type: 'dir' | 'file'
  size: number
  mtime: number
}

// WebSocket messages server → client.
// Remote (agent) messages additionally carry host/hostLabel, added by the hub.
export interface SessionStateSnapshot {
  type: 'session-state'
  revision: number
  sessions: Session[]
  workspaceActivity?: Record<string, number>
  activityError?: string
}

export type WsMessage =
  | SessionStateSnapshot
  | { type: 'sessions'; sessions: Session[] }
  | { type: 'host-connection'; host: string; online: boolean }
  | { type: 'activity'; id: string; lastActivityAt: number }
  | { type: 'spawned'; id: string; cwd: string; cmd: string; status: string; sessionName: string; host?: string; hostLabel?: string; reqId?: string }
  | { type: 'snapshot'; id: string; data: string; cols?:number; rows?:number; fullRows?:boolean; gridVersion?:number; dynamicWidth?:boolean; wrappedRows?:number[] }
  | { type: 'screen'; id: string; data: string; cols?:number; rows?:number; fullRows?:boolean; gridVersion?:number; dynamicWidth?:boolean; wrappedRows?:number[] }
  | { type: 'stream'; id: string; data: string }
  | { type: 'status'; id: string; status: string }
  | { type: 'removed'; id: string }
  | { type: 'cwd'; id: string; cwd: string }
  | ({ type:'session-view' } & SharedView)
  | { type: 'aiState'; id: string; state: string; completionId?: string | null }
  | { type: 'info'; id: string; process: string; createdAt: number; memKB: number; altScreen?: boolean; autoTitle?: string }
  | { type: 'progress'; progress: Record<string, Progress> }
  | { type: 'spawn-error'; reqId: string; error: string; host?: string; hostLabel?: string }
  | { type: 'tunnel'; url: string }
