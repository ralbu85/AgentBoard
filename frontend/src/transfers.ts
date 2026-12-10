import {create} from 'zustand'
import {uiId} from './uiId'

// Files go up through one queue that belongs to the page, not to a panel: a
// panel closed or a workspace switched leaves its uploads running. Each file
// goes in pieces (`/api/upload` with an offset), so a dropped connection or a
// server restart costs one piece; the upload waits and continues where the
// server's part ends. Only leaving the page stops it, and the page asks first.

export type UploadStatus = 'waiting' | 'sending' | 'retrying' | 'exists' | 'done' | 'failed' | 'canceled'
export interface Upload {
  id: string
  key: string                         // the server's name for the part (32 hex)
  file: File
  dir: string
  name: string
  size: number
  sent: number                        // bytes the server holds
  piece: number                       // bytes of the piece in flight
  status: UploadStatus
  exists: 'ask' | 'replace' | 'keep'  // what to do about a file of the same name
  error?: string
  path?: string
}
interface Transfers {
  uploads: Upload[]
  landed: number                      // counts finished uploads, so file lists reload
}
export const useTransfers = create<Transfers>(() => ({uploads: [], landed: 0}))

export const PIECE = 16 * 1024 * 1024
const RETRIES = 30                    // with waits up to 30 s: about a quarter of an hour offline
const ACTIVE: UploadStatus[] = ['waiting', 'sending', 'retrying']

const find = (id: string) => useTransfers.getState().uploads.find(u => u.id === id)
const patch = (id: string, change: Partial<Upload>) =>
  useTransfers.setState(s => ({uploads: s.uploads.map(u => u.id === id ? {...u, ...change} : u)}))
const hex = () => uiId().replace(/-/g, '')
const query = (u: Upload, extra: Record<string, string> = {}) =>
  new URLSearchParams({dir: u.dir, name: u.name, upload: u.key, ...extra}).toString()

export const activeUploads = () => useTransfers.getState().uploads.filter(u => ACTIVE.includes(u.status))

export function upload(dir: string, files: Iterable<File>) {
  const added: Upload[] = [...files].map(file => ({
    id: uiId(), key: hex(), file, dir, name: file.name, size: file.size, sent: 0, piece: 0, status: 'waiting', exists: 'ask',
  }))
  if (!added.length) return
  useTransfers.setState(s => ({uploads: [...s.uploads, ...added]}))
  void run()
}

export function cancelUpload(id: string) {
  const u = find(id)
  if (!u || (!ACTIVE.includes(u.status) && u.status !== 'exists')) return
  patch(id, {status: 'canceled', piece: 0})
  if (current?.id === id) current.xhr.abort()
  if (u.sent > 0 || u.status === 'sending') void fetch(`/api/upload?${query(u)}`, {method: 'DELETE', credentials: 'include'}).catch(() => {})
}
export const cancelAll = () => { for (const u of useTransfers.getState().uploads) cancelUpload(u.id) }

/** A file of the same name is there: put this one in its place, keep both, or leave it. */
export function settleExisting(id: string, choice: 'replace' | 'keep' | 'skip') {
  if (find(id)?.status !== 'exists') return
  if (choice === 'skip') { patch(id, {status: 'canceled'}); return }
  patch(id, {status: 'waiting', exists: choice, sent: 0})
  void run()
}

export function retryUpload(id: string) {
  if (find(id)?.status !== 'failed') return
  patch(id, {status: 'waiting', error: undefined})   // the server says where its part ends
  void run()
}

export const clearFinished = () =>
  useTransfers.setState(s => ({uploads: s.uploads.filter(u => ACTIVE.includes(u.status) || u.status === 'exists' || u.status === 'failed')}))

let running = false
let current: {id: string; xhr: XMLHttpRequest} | null = null

async function run() {
  if (running) return
  running = true
  try {
    for (let next = nextWaiting(); next; next = nextWaiting()) await send(next.id)
  } finally { running = false }
}
const nextWaiting = () => useTransfers.getState().uploads.find(u => u.status === 'waiting')
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function send(id: string) {
  let failures = 0
  patch(id, {status: 'sending', error: undefined})
  for (;;) {
    const u = find(id)
    if (!u || u.status !== 'sending') return
    const result = await piece(u, u.sent, Math.min(u.size, u.sent + PIECE))
    if (find(id)?.status !== 'sending') return   // canceled meanwhile
    const data = result.data
    if (result.ok && typeof data?.path === 'string') {
      patch(id, {status: 'done', sent: u.size, piece: 0, path: data.path, name: data.name || u.name})
      useTransfers.setState(s => ({landed: s.landed + 1}))
      return
    }
    if (result.ok && typeof data?.offset === 'number') { failures = 0; patch(id, {sent: data.offset, piece: 0}); continue }
    if (result.status === 409 && data?.exists) { patch(id, {status: 'exists', piece: 0}); return }
    // The server holds a different amount than this page thought: continue from its end.
    if (result.status === 409 && typeof data?.offset === 'number') { patch(id, {sent: data.offset, piece: 0}); continue }
    if (result.status >= 400 && result.status < 500 && result.status !== 408 && result.status !== 429) {
      patch(id, {status: 'failed', piece: 0, error: data?.error || `HTTP ${result.status}`})
      return
    }
    // No answer, or the server is restarting (a deploy): wait, then ask again.
    if (++failures > RETRIES) { patch(id, {status: 'failed', piece: 0, error: '연결이 끊겨 멈췄습니다. 다시 시도할 수 있습니다.'}); return }
    patch(id, {status: 'retrying', piece: 0, error: '연결을 기다리는 중…'})
    await sleep(Math.min(30_000, 1000 * 2 ** (failures - 1)))
    if (find(id)?.status !== 'retrying') return
    patch(id, {status: 'sending', error: undefined})
  }
}

function piece(u: Upload, start: number, end: number): Promise<{ok: boolean; status: number; data: any}> {
  return new Promise(resolve => {
    const xhr = new XMLHttpRequest()
    current = {id: u.id, xhr}
    const done = (status: number) => {
      if (current?.xhr === xhr) current = null
      let data: any = null
      try { data = JSON.parse(xhr.responseText) } catch { /* no body: the server is down */ }
      resolve({ok: status >= 200 && status < 300 && data?.ok === true, status, data})
    }
    xhr.open('POST', `/api/upload?${query(u, {offset: String(start), size: String(u.size), exists: u.exists})}`)
    xhr.withCredentials = true
    xhr.upload.onprogress = e => patch(u.id, {piece: e.loaded})
    xhr.onload = () => done(xhr.status)
    xhr.onerror = () => done(0)
    xhr.onabort = () => done(0)
    xhr.send(u.file.slice(start, end))
  })
}

/** Saves a file as it is on disk: the server names it and sends its size, so
 *  the browser shows progress and can resume. */
export function downloadFile(path: string) {
  const a = document.createElement('a')
  a.href = `/api/file-raw?path=${encodeURIComponent(path)}&download=1`
  a.click()
}

/** Saves text that exists only in this page (a diff, a log, an unsaved tab). */
export function downloadText(name: string, text: string, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], {type}))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
