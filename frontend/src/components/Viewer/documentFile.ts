import {useCallback, useEffect, useRef, useState} from 'react'
import type {ViewerTab} from '../../store'
import {registerDocument, type Flushed} from '../../documentFlush'
import {quietJson, type SaveState} from './docSync'

/** The file of a document edited in an editor that holds its own copy (Hangul,
 *  Word, Excel, PowerPoint): the bytes as read, and the editor's export written
 *  back over the file, by the same policy as text (a moment after the last
 *  edit, at once on Ctrl+S, before the tab closes). What differs is the merge:
 *  bytes can't be merged, so a file changed on disk loads by itself only when
 *  the tab has nothing unsaved; otherwise autosave stops and the reader picks.
 *  A write names the version it replaces (409 when the disk moved on), and the
 *  first write of a tab keeps the file as it was (`/api/file-bytes` backup). */

export interface DocumentExport {
  /** The document as the editor holds it now; throws with a reader-facing message to refuse. */
  bytes: () => Promise<Uint8Array>
  /** The write landed: the editor may clear its own unsaved mark. */
  saved?: () => void
}

export interface DocumentFile {
  /** The file as last read; `key` changes with each read, so an editor opens it afresh. */
  file: {bytes: Uint8Array; key: number} | null
  loadError: string
  state: SaveState
  error: string
  /** The disk changed while this tab had unsaved work. */
  outside: boolean
  /** Where the file was kept before this tab first wrote over it. */
  backup: string
  /** The editor committed an edit. */
  edited: () => void
  /** The editor that can export the document now (null while none can). */
  setExport: (next: DocumentExport | null) => void
  /** Write unsaved work now (Ctrl+S, leaving 편집). */
  save: () => Promise<Flushed>
  /** Read the disk's version, dropping unsaved work. */
  reread: () => void
  /** Write this tab's version over the disk's. */
  keepMine: () => Promise<Flushed>
}

const RETRY = 10_000

/** `beforeReplace`: a read is about to land while the editor still shows the version before it
 *  (none for the first), so it can note where the reader is. */
export function useDocumentFile(tab: ViewerTab, opts: {source?: string; writable: boolean; idle?: number; beforeReplace?: () => void}): DocumentFile {
  const {source, writable, idle = 1500} = opts
  const path = tab.path
  const beforeReplace = useRef(opts.beforeReplace)
  beforeReplace.current = opts.beforeReplace
  const [file, setFile] = useState<DocumentFile['file']>(null)
  const [loadError, setLoadError] = useState('')
  const [state, setState] = useState<SaveState>('saved')
  const [error, setError] = useState('')
  const [outside, setOutsideState] = useState(false)
  const [backup, setBackup] = useState('')
  const [reads, setReads] = useState(0)
  const signature = useRef('')         // the disk version the tab's copy is (read or last written)
  const dirty = useRef(false)
  const edits = useRef(0)
  const writing = useRef(false)
  const backedUp = useRef(false)
  const outsideRef = useRef(false)
  const exporter = useRef<DocumentExport | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const chain = useRef<Promise<Flushed>>(Promise.resolve({ok: true}))
  const setOutside = (on: boolean) => { outsideRef.current = on; setOutsideState(on) }

  const url = source || tab.content
  useEffect(() => {
    let alive = true
    setLoadError('')
    void (async () => {
      try {
        const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}_v=${reads}`, {credentials: 'include'})
        if (!res.ok) {
          const data = await res.json().catch(() => null)
          throw new Error(typeof data?.error === 'string' ? data.error : '파일을 읽지 못했습니다.')
        }
        const bytes = new Uint8Array(await res.arrayBuffer())
        if (!alive) return
        signature.current = res.headers.get('X-File-Signature') || ''
        dirty.current = false
        window.clearTimeout(timer.current)
        setOutside(false)
        setState('saved')
        setError('')
        beforeReplace.current?.()
        setFile(f => ({bytes, key: (f?.key || 0) + 1}))
      } catch (e) {
        if (alive) setLoadError(e instanceof Error ? e.message : '파일을 읽지 못했습니다.')
      }
    })()
    return () => { alive = false }
  }, [url, reads])

  const write = useCallback(async (force: boolean): Promise<Flushed> => {
    if (!writable || (!dirty.current && !force)) return {ok: true}
    const out = exporter.current
    if (!out) return {ok: false, error: '편집기가 아직 준비되지 않았습니다.'}
    if (outsideRef.current && !force) return {ok: false, error: '파일이 바깥에서 바뀌어 저장을 멈췄습니다.'}
    window.clearTimeout(timer.current)
    writing.current = true
    setState('saving')
    const seen = edits.current
    try {
      const bytes = await out.bytes()
      const expected = force ? (await quietJson(`/api/file-stat?path=${encodeURIComponent(path)}`))?.signature : signature.current
      if (typeof expected !== 'string' || !expected) throw new Error('파일의 지금 상태를 읽지 못했습니다.')
      const res = await fetch(`/api/file-bytes?path=${encodeURIComponent(path)}&expected=${encodeURIComponent(expected)}${backedUp.current ? '' : '&backup=1'}`,
        {method: 'POST', credentials: 'include', headers: {'Content-Type': 'application/octet-stream'}, body: bytes})
      const data = await res.json().catch(() => null)
      if (res.status === 409) {
        setOutside(true)
        setState('conflict')
        return {ok: false, error: '파일이 바깥에서 바뀌어 저장을 멈췄습니다.'}
      }
      if (!res.ok || !data?.ok) throw new Error(typeof data?.error === 'string' ? data.error : `저장하지 못했습니다 (HTTP ${res.status}).`)
      signature.current = data.signature
      backedUp.current = true
      if (data.backup) setBackup(data.backup)
      setOutside(false)
      setError('')
      out.saved?.()
      if (edits.current === seen) { dirty.current = false; setState('saved') }
      else { setState('pending'); timer.current = window.setTimeout(() => void save(), idle) }
      return {ok: true}
    } catch (e) {
      const message = e instanceof Error ? e.message : '저장하지 못했습니다.'
      setState('error')
      setError(message)
      timer.current = window.setTimeout(() => void save(), RETRY)
      return {ok: false, error: message}
    } finally {
      writing.current = false
    }
  }, [path, writable, idle])

  // One write at a time, in order.
  const run = (force: boolean) => (chain.current = chain.current.then(() => write(force)))
  const save = useCallback(() => run(false), [write])
  const keepMine = useCallback(() => run(true), [write])

  const edited = useCallback(() => {
    edits.current++
    dirty.current = true
    if (outsideRef.current || !writable) return
    setState('pending')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void save(), idle)
  }, [save, writable, idle])

  // Follow the disk: a version this tab didn't write loads once it holds still for a tick.
  useEffect(() => {
    if (!path.startsWith('/')) return
    let alive = true, busy = false, moving = ''
    const check = async () => {
      if (busy || writing.current || document.visibilityState === 'hidden') return
      busy = true
      try {
        const now = (await quietJson(`/api/file-stat?path=${encodeURIComponent(path)}`))?.signature
        if (!alive || typeof now !== 'string' || !signature.current || now === signature.current || writing.current) { moving = ''; return }
        if (now !== moving) { moving = now; return }
        moving = ''
        if (!dirty.current) setReads(n => n + 1)
        else if (!outsideRef.current) { setOutside(true); setState('conflict') }
      } catch { /* offline */ } finally { busy = false }
    }
    const poll = window.setInterval(check, 1000)
    return () => { alive = false; window.clearInterval(poll) }
  }, [path])

  // A closing tab, a pane letting the editor go and a reload for a new build save first.
  useEffect(() => registerDocument(tab.id, {dirty: () => writable && dirty.current, flush: save}), [tab.id, save, writable])
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => { if (writable && dirty.current) e.preventDefault() }
    window.addEventListener('beforeunload', leave)
    return () => { window.removeEventListener('beforeunload', leave); window.clearTimeout(timer.current) }
  }, [writable])

  return {
    file, loadError, state, error, outside, backup, edited,
    setExport: useCallback((next: DocumentExport | null) => { exporter.current = next }, []),
    save, reread: () => setReads(n => n + 1), keepMine,
  }
}
