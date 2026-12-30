import {useEffect, useRef, useState} from 'react'
import {isEditableFile, useStore, type ViewerTab} from '../../store'
import {noteOnDisk, signatureOf} from '../../fileReads'
import {useToasts} from '../../toasts'
import {api} from '../../api'
import {merge3} from './merge3'

// One sync policy for every open file: edits save themselves (a second after
// typing stops, or at once when an edit is committed), and an agent's writes to
// the file show up within a second while the tab is open.

export const SAVE_DELAY = 1000
const RETRY_DELAY = 5000
// A long document over a slow link took more than a poll's 10 s, and never arrived.
const readFile = async (path: string) => {
  const file = await quietJson(`/api/file?path=${encodeURIComponent(path)}`, 60_000)
  noteOnDisk(path, file?.version, file?.signature)
  return file
}
const AWAY_TICKS = 3   // a page kept behind another tab looks at the disk every third second

// Polling must stay quiet: a deleted file would otherwise toast every second.
// A request that never answers (a dropped mobile link) must not stall the poll for good.
export const quietJson = async (url: string, limit = 10_000) => {
  const res = await fetch(url, {credentials: 'include', signal: AbortSignal.timeout?.(limit)})
  return res.ok ? res.json() : null
}
const findTab = (id: string, ownerKey: string) => useStore.getState()._viewerState[ownerKey]?.tabs.find(t => t.id === id)
const toast = (text: string) => useToasts.getState().push(text)
export const readPref = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
export const writePref = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* private mode */ } }

export type SaveState = 'saved' | 'pending' | 'saving' | 'error' | 'conflict'
export const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

/** Autosave and disk follow for one open file tab. Nothing loads from disk
 *  while `paused` (an inline editor is open); `onLoad` runs just before a disk
 *  version replaces the buffer. When the tab and the file both changed, the
 *  tab's changes go into the file's version; only when both changed the same
 *  lines does autosave stop and `conflict` ask which one to keep. `away`: the
 *  page is kept behind another tab, and goes on following the disk there, so
 *  it is up to date when the reader comes back. `waiting`: the file changed
 *  while `paused` holds it. */
export function useDocSync(tab: ViewerTab, ownerKey: string, opts: {paused?: () => boolean; onLoad?: (content: string) => void; away?: boolean} = {}) {
  const live = isEditableFile(tab)
  const id = tab.id
  const [state, setState] = useState<SaveState>('saved')
  const [error, setError] = useState('')
  const [conflict, setConflictState] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const signature = useRef('')   // the file on disk as this tab last read or wrote it
  const latest = useRef(opts); latest.current = opts
  const checkNow = useRef(() => {})
  const writes = useRef(0)
  const timer = useRef(0)
  const stopped = useRef(false)
  const setConflict = (on: boolean) => {
    stopped.current = on
    setConflictState(on)
    if (on) { window.clearTimeout(timer.current); setState('conflict') }
  }
  const settle = () => { if (!writes.current) setState(findTab(id, ownerKey)?.dirty ? 'pending' : 'saved') }

  const flush = () => {
    window.clearTimeout(timer.current)
    if (!live || stopped.current || !findTab(id, ownerKey)?.dirty) return
    writes.current++
    setState('saving')
    void useStore.getState().saveTab(id, ownerKey).then(async res => {
      // The agent wrote the file too: put this tab's changes into its version and save that.
      // A few rounds at most, in case it keeps writing.
      const file = res && !res.ok && res.conflict && merges.current < 3 ? await readQuiet() : null
      writes.current--
      if (file && rebase(file)) { merges.current++; flushRef.current(); return }
      merges.current = 0
      if (!res || res.ok) { if (res) { signature.current = res.signature || ''; noteOnDisk(tab.path, res.version, res.signature) } setError(''); settle(); return }
      if (res.conflict) { setConflict(true); return }
      setState('error'); setError(res.error)
      timer.current = window.setTimeout(() => flushRef.current(), RETRY_DELAY)   // offline: retry quietly
    })
  }
  const flushRef = useRef(flush); flushRef.current = flush
  const merges = useRef(0)
  const readQuiet = async () => {
    const file = await readFile(tab.path).catch(() => null)
    return typeof file?.content === 'string' && typeof file.version === 'string' ? file as {content: string; version: string} : null
  }
  // The tab and the file both changed since the version the tab last saw: the
  // disk version with this tab's changes merged in (lines only one side changed),
  // left for autosave to write. False when both changed the same lines.
  const rebase = (file: {content: string; version: string}) => {
    const current = findTab(id, ownerKey)
    const merged = current?.disk !== undefined ? merge3(current.disk, current.content, file.content) : null
    if (merged === null) return false
    latest.current.onLoad?.(merged)   // undo steps predate the agent's write
    useStore.getState().updateTab(id, merged, ownerKey)
    useStore.getState().markTabSaved(id, file.content, file.version, ownerKey)
    setConflict(false); setError(''); settle()
    return true
  }

  // A changed buffer saves itself once typing stops.
  useEffect(() => {
    if (!live || !tab.dirty || stopped.current) return
    if (!writes.current) setState('pending')
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flushRef.current(), SAVE_DELAY)
  }, [tab.content, tab.dirty])
  // Leaving the tab or the page saves what is pending.
  useEffect(() => {
    const hide = () => { if (document.visibilityState === 'hidden') flushRef.current() }
    document.addEventListener('visibilitychange', hide)
    return () => { document.removeEventListener('visibilitychange', hide); flushRef.current(); window.clearTimeout(timer.current) }
  }, [])
  useEffect(() => { if (opts.away) flushRef.current() }, [opts.away])

  const load = (content: string, version: string) => {
    latest.current.onLoad?.(content)
    useStore.getState().updateTab(id, content, ownerKey)
    useStore.getState().markTabSaved(id, content, version, ownerKey)
    setConflict(false); setError(''); setState('saved')
  }
  // A version read from disk: take it, note that it matches the tab, merge the tab's changes into it, or stop for a conflict.
  const take = (file: {content: string; version: string}) => {
    const current = findTab(id, ownerKey)
    if (!current || file.version === current.version) return
    if (file.content === current.content) {
      useStore.getState().markTabSaved(id, current.content, file.version, ownerKey)
      setConflict(false); settle()
      return
    }
    if (current.dirty) { if (!rebase(file)) setConflict(true); return }
    load(file.content, file.version)
  }
  // Poll /api/file-stat (cheap) and read the file only when it changed.
  useEffect(() => {
    if (!live) return
    let alive = true, busy = false, tick = 0
    // The text this tab was just given, or last had here, is the file's as long as its signature holds.
    signature.current = signatureOf(tab.path, findTab(id, ownerKey)?.version)
    const path = encodeURIComponent(tab.path)
    const check = async () => {
      if (busy || document.visibilityState === 'hidden') return
      busy = true
      try {
        const stat = await quietJson(`/api/file-stat?path=${path}`)
        if (!alive || typeof stat?.signature !== 'string' || writes.current) return
        if (stat.signature === signature.current) { setWaiting(false); return }
        // An open editor holds the new version; the toolbar says that there is one.
        if (latest.current.paused?.()) { if (signature.current) setWaiting(true); return }
        const from = findTab(id, ownerKey)?.version
        const file = await readFile(tab.path)
        if (typeof file?.version !== 'string' || typeof file.content !== 'string' || writes.current || latest.current.paused?.()) return
        // The tab closed while the text was on its way: it still takes it, or a
        // reader who looks in for a moment at a time never gets the new version.
        const now = findTab(id, ownerKey)
        if (!alive && (!now || now.dirty || now.version !== from)) return
        if (alive) { signature.current = stat.signature; setWaiting(false) }
        take(file)
      } catch { /* offline: the next tick retries */ } finally { busy = false }
    }
    checkNow.current = () => void check()
    void check()
    const poll = window.setInterval(() => { if (!latest.current.away || ++tick % AWAY_TICKS === 0) void check() }, 1000)
    window.addEventListener('focus', check)
    return () => { alive = false; window.clearInterval(poll); window.removeEventListener('focus', check) }
  }, [id, tab.path, ownerKey, live])
  useEffect(() => { if (!opts.away) checkNow.current() }, [opts.away])

  const readDisk = async () => {
    const file = await readFile(tab.path).catch(() => null)
    if (typeof file?.content !== 'string' || typeof file.version !== 'string') { toast('파일을 다시 읽지 못했습니다.'); return null }
    return file as {content: string; version: string}
  }
  // 새로고침: read the file now rather than waiting for the poll (which an open editor holds).
  const reread = async () => {
    if (!live || writes.current) return
    const file = await readDisk()
    if (file) take(file)
  }
  const keepDisk = async () => {
    if (!window.confirm('이 탭의 수정을 버리고 디스크의 파일을 불러올까요?')) return
    const file = await readDisk()
    if (file) load(file.content, file.version)
  }
  const keepMine = async () => {
    if (!window.confirm('디스크에서 바뀐 내용을 이 탭의 내용으로 덮어쓸까요?')) return
    const file = await readDisk(), current = findTab(id, ownerKey)
    if (!file || !current) return
    const res = await api.saveFile(current.path, current.content, file.version, current.encoding)
    if (!res.ok) { toast(`저장하지 못했습니다: ${res.error}`); return }
    useStore.getState().markTabSaved(id, current.content, res.version, ownerKey)
    setConflict(false); setError(''); settle()
  }
  return {state, error, conflict, waiting, flush, reread, keepDisk, keepMine}
}

/** Counts changes to a file on disk (checked once a second while visible) for
 *  views that reload rather than edit (PDF, images). A change counts once the
 *  file has stopped changing, so a half-written PDF is never loaded. A view
 *  that keeps a copy names its version (`shown`): a change made while it wasn't
 *  watching (another tab in front) then counts too. */
export function useFileChanges(path?: string, shown?: () => string | undefined) {
  const [changes, setChanges] = useState(0)
  const shownRef = useRef(shown)
  shownRef.current = shown
  useEffect(() => {
    setChanges(0)
    if (!path) return
    let alive = true, busy = false, seen = '', moving = '', known = false
    const check = async () => {
      if (busy || document.visibilityState === 'hidden') return
      busy = true
      try {
        const stat = await quietJson(`/api/file-stat?path=${encodeURIComponent(path)}`)
        if (!alive || typeof stat?.signature !== 'string') return
        const on = known ? '' : shownRef.current?.()
        if (on) { seen = on; known = true }
        if (!seen) seen = stat.signature
        else if (stat.signature === seen) moving = ''
        else if (stat.signature !== moving) moving = stat.signature
        else { seen = moving; moving = ''; setChanges(n => n + 1) }
      } catch { /* offline */ } finally { busy = false }
    }
    void check()
    const poll = window.setInterval(check, 1000)
    return () => { alive = false; window.clearInterval(poll) }
  }, [path])
  return changes
}
