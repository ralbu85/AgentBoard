import { readText } from './fileReads'
import { useToasts } from './toasts'

const BASE = ''
// Endpoints whose failures the caller handles (we do not auto-toast).
const SILENT = new Set(['/api/login', '/api/workers', '/api/config', '/api/ended/open'])

function reportFailure(url: string, body: unknown, status: number) {
  if (SILENT.has(url)) return
  const b = body as { error?: unknown; detail?: unknown } | null
  const detail = b?.error ?? b?.detail ?? (status >= 400 ? `HTTP ${status}` : 'request failed')
  const label = url.replace(/^\/api\//, '')
  useToasts.getState().push(`${label}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
}

async function mutate(method: string, url: string, body: object) {
  try {
    const res = await fetch(BASE + url, {
      method, headers: { 'Content-Type': 'application/json' },
      credentials: 'include', body: JSON.stringify(body),
    })
    const data = await res.json()
    if (!res.ok || data?.ok === false || data?.error) {
      reportFailure(url, data, res.status)
      return { ...data, ok: false }
    }
    return data
  } catch {
    reportFailure(url, { error: '연결 실패. 변경사항을 저장하지 못했습니다.' }, 0)
    return { ok: false }
  }
}
const post = (url: string, body: object = {}) => mutate('POST', url, body)

export type SaveResult = { ok: true; version: string; signature?: string }   // signature: as /api/file-stat names the file just written
  | { ok: false; conflict: boolean; error: string }
/** Autosave reports in the document's own toolbar, so no failure toast here.
 *  `conflict`: the file changed on disk since `expectedVersion`. */
async function saveQuiet(path: string, content: string, expectedVersion?: string, encoding?: string): Promise<SaveResult> {
  try {
    const res = await fetch(BASE + '/api/file', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      // A file in UTF-16 or CP949 is saved back in it (backend/textfile.py).
      credentials: 'include', body: JSON.stringify({ path, content, expectedVersion, ...(encoding && encoding !== 'utf-8' ? {encoding} : {}) }),
    })
    const data = await res.json().catch(() => null)
    if (res.ok && data?.ok === true && typeof data.version === 'string') return { ok: true, version: data.version, signature: data.signature }
    return { ok: false, conflict: res.status === 409, error: typeof data?.error === 'string' ? data.error : `HTTP ${res.status}` }
  } catch {
    return { ok: false, conflict: false, error: '연결 실패' }
  }
}
const put = (url: string, body: object = {}) => mutate('PUT', url, body)

async function get(url: string) {
  const res = await fetch(BASE + url, { credentials: 'include' })
  const data = await res.json()
  if (!res.ok || data?.ok === false) {
    reportFailure(url, data, res.status)
    throw new Error(data?.error || `HTTP ${res.status}`)
  }
  return data
}

export const api = {
  sessionState: () => get('/api/session-state'),
  acknowledgeCompletion: (id: string, event: string) => post('/api/session-state/acknowledge', {id, event}),
  sessionView: () => get('/api/session-view'),
  changeSessionView: (change:object) => post('/api/session-view',change),
  login: (pw: string) => post('/api/login', { pw }),
  workers: () => get('/api/workers'),
  hosts: () => get('/api/hosts'),
  spawn: (cwd: string, cmd = '', host = 'local', reqId = '') => post('/api/spawn', { cwd, cmd, host, reqId }),
  /** Not `sure`: may answer `{asks}`, why to ask the reader first, and leaves the session running. */
  kill: (id: string, sure = true) => post('/api/kill', { id, sure }),
  ended: () => get('/api/ended'),
  /** When each session of this computer was last used, and what ending it would cost. */
  sessionUse: () => get('/api/session-use'),
  reopen: (id: string) => post('/api/ended/open', { id }),
  remove: (id: string) => post('/api/remove', { id }),
  reconnect: (id: string) => post('/api/reconnect', { id }),
  attachAll: () => post('/api/attach-all'),
  input: (id: string, text: string) => post('/api/input', { id, text }),
  paste: (id: string, text: string) => post('/api/paste', { id, text }),
  key: (id: string, key: string) => post('/api/key', { id, key }),
  config: () => get('/api/config'),
  profiles: () => get('/api/profiles'),
  saveProfiles: (profiles: object[]) => put('/api/profiles', { profiles }),
  pushKey: () => get('/api/push/key'),
  pushSubscribe: (sub: object) => post('/api/push/subscribe', sub),
  pushUnsubscribe: (endpoint: string) => post('/api/push/unsubscribe', { endpoint }),
  browse: (path: string) => get(`/api/browse?path=${encodeURIComponent(path)}`),
  files: (path: string) => get(`/api/files?path=${encodeURIComponent(path)}`),
  /** A file's text; throws with the server's answer (`status`) where there is none to give. */
  readFile: async (path: string) => {
    const file = await readText(path)
    if (file.status >= 400) throw Object.assign(Error(file.error || `HTTP ${file.status}`), {status: file.status})
    return file
  },
  gitDiff: (path: string) => get(`/api/git/diff?path=${encodeURIComponent(path)}`),
  capture: (id: string) => get(`/api/capture?id=${encodeURIComponent(id)}`),
  writeFile: (path: string, content: string, expectedVersion?: string) => post('/api/file', { path, content, expectedVersion }),
  saveFile: saveQuiet,
  rename: (from: string, to: string) => post('/api/rename', { from, to }),
  delete: (path: string) => post('/api/delete', { path }),
  mkdir: (path: string) => post('/api/mkdir', { path }),
  loadNotes: (path: string) => get(`/api/notes?path=${encodeURIComponent(path)}`),
  /** A file's memos: line memos of a text file (FileContent's `Memo`), or a PDF's (pdfMemos). */
  saveNotes: (path: string, notes: object[]) => post('/api/notes', { path, notes }),
  deleteNote: (path: string, startLine: number, endLine: number) => post('/api/notes/delete', { path, startLine, endLine }),
  /** A small file in one request (a notebook copy); a name that exists is refused. Files people
   *  upload go through `transfers.upload`, in pieces that survive a dropped connection. */
  upload: async (dir: string, file: File): Promise<{ ok: boolean; path?: string; error?: string }> => {
    try {
      const res = await fetch(`/api/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', credentials: 'include', body: file })
      const data = await res.json().catch(() => null)
      return res.ok && data?.ok === true ? data : { ok: false, error: data?.error || `HTTP ${res.status}` }
    } catch { return { ok: false, error: '연결 실패' } }
  },
  transcribeAvailable: (): Promise<boolean> => fetch('/api/transcribe', { credentials: 'include' })
    .then(res => res.ok ? res.json() : null).then(data => data?.available === true, () => false),
  transcribeWarm: () => { void fetch('/api/transcribe/warm', { method: 'POST', credentials: 'include' }).catch(() => {}) },
  /** Speech → text on this server (voiceInput.ts); the caller reports failures. */
  transcribe: async (audio: Blob): Promise<{ ok: true; text: string } | { ok: false; error: string }> => {
    try {
      const res = await fetch('/api/transcribe', { method: 'POST', credentials: 'include', body: audio, headers: { 'Content-Type': audio.type || 'application/octet-stream' } })
      const data = await res.json().catch(() => null)
      if (res.ok && data?.ok === true) return { ok: true, text: String(data.text || '') }
      return { ok: false, error: data?.error || `음성 인식 실패 (HTTP ${res.status})` }
    } catch { return { ok: false, error: '서버에 연결하지 못해 음성을 보내지 못했습니다.' } }
  },
}
