import { KindMark } from './KindMark'
import { FileName } from './FileName'
import { WorkbenchIcon } from './WorkbenchIcon'
import { leaveFirst } from './Slide'
import { kindOfName } from '../fileKinds'
import { useState, useEffect, useRef, useCallback } from 'react'
import { api } from '../api'
import { useStore, viewerKey } from '../store'
import type { FileEntry } from '../types'
import { downloadFile, upload, useTransfers } from '../transfers'
import { onFolder, openPath } from './Viewer/openFile'
import { useToasts } from '../toasts'

// Folders as last listed here: shown at once, and listed again.
const listed = new Map<string, FileEntry[]>()

// ── Tree Node component (VS Code style) ──
function TreeDir({ dirPath, name, depth, onFileClick, refresh, bump, onUpload, dropDir }: {
  dirPath: string; name: string; depth: number
  onFileClick: (path: string, entry: FileEntry) => void
  refresh: number; bump: () => void
  onUpload: (dir: string) => void   // pick files to put in this folder
  dropDir: string | null            // the folder files dragged over the tree would go to
}) {
  const [open, setOpen] = useState(() => depth === 0 || localStorage.getItem('agentboard.tree:' + dirPath) === 'open')
  const [entries, setEntries] = useState<FileEntry[]>(() => listed.get(dirPath) || [])
  const [loaded, setLoaded] = useState(false)

  const reload = useCallback(async () => {
    try {
      const res = await api.files(dirPath)
      setEntries(res.entries || [])
      listed.set(dirPath, res.entries || [])
      setLoaded(true)
    } catch { /* */ }
  }, [dirPath])

  useEffect(() => { if (open && !loaded) reload() }, [open, loaded, reload])
  // Auto-open root
  useEffect(() => { if (depth === 0) { setOpen(true); reload() } }, [depth, reload])
  // Reload when a file op elsewhere bumps the shared refresh token.
  useEffect(() => { if (loaded) reload() }, [refresh])

  // A folder named in a conversation: every level down to it opens, with what is new in it, and its row comes into view.
  const row = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => onFolder(path => {
    if (path !== dirPath && !path.startsWith(dirPath + '/')) return
    localStorage.setItem('agentboard.tree:' + dirPath, 'open')
    setOpen(true)
    reload()
    if (path !== dirPath) return
    row.current?.scrollIntoView?.({ block: 'center' })
    setShown(true)
    return true
  }), [dirPath, reload])

  const toggle = () => { localStorage.setItem('agentboard.tree:' + dirPath, open ? 'closed' : 'open'); setOpen(!open); if (!loaded) reload() }

  return (
    <>
      {depth > 0 && (
        <div ref={row} className={`tree-row tree-dir${dropDir === dirPath ? ' drop-target' : ''}${shown ? ' shown' : ''}`} onAnimationEnd={() => setShown(false)} data-dir={dirPath} data-tip={name} data-tip-cut style={{ paddingLeft: depth * 12 + 4 }} onClick={toggle}>
          <span className={`tree-arrow ${open ? 'open' : ''}`}><WorkbenchIcon name="chevron-right" /></span>
          <span className="tree-icon"><WorkbenchIcon name="folder" /></span>
          <span className="tree-label"><span className="tree-name tree-dirname"><FileName name={name}/></span></span>
          <RowActions>
            <button title="이 폴더에 파일 올리기" aria-label="이 폴더에 파일 올리기" onClick={() => onUpload(dirPath)}><WorkbenchIcon name="upload" /></button>
            <button title="새 폴더" aria-label="새 폴더" onClick={() => doMkdir(dirPath, bump)}><WorkbenchIcon name="folder-plus" /></button>
            <button title="이름 변경" aria-label="이름 변경" onClick={() => doRename(dirPath, name, bump)}><WorkbenchIcon name="pencil" /></button>
            <button title="삭제" aria-label="삭제" onClick={() => doDelete(dirPath, name, bump)}><WorkbenchIcon name="trash" /></button>
          </RowActions>
        </div>
      )}
      {open && entries.map(entry => {
        const full = `${dirPath}/${entry.name}`
        if (entry.type === 'dir') {
          return <TreeDir key={entry.name} dirPath={full} name={entry.name} depth={depth + 1} onFileClick={onFileClick} refresh={refresh} bump={bump} onUpload={onUpload} dropDir={dropDir} />
        }
        return (
          <div key={entry.name} className="tree-row tree-file" data-warm-file={full} data-warm-size={entry.size} data-dir={dirPath} data-tip={`${entry.name}\n${fmtSize(entry.size)}`} data-tip-cut style={{ paddingLeft: (depth + 1) * 12 + 4 }}
            onClick={() => onFileClick(full, entry)}>
            <span className="tree-arrow-space" />
            <KindMark kind={kindOfName(entry.name)}/>
            {/* The size stands at the right of the first line, the lines after it have the whole width; a name on one line leaves it out where both don't fit. */}
            <span className="tree-label"><span className="tree-size">{fmtSize(entry.size)}</span><span className="tree-name"><FileName name={entry.name}/></span></span>
            <RowActions>
              <button title="다운로드" aria-label="다운로드" onClick={() => downloadFile(full)}><WorkbenchIcon name="download" /></button>
              <button title="이름 변경" aria-label="이름 변경" onClick={() => doRename(full, entry.name, bump)}><WorkbenchIcon name="pencil" /></button>
              <button title="삭제" aria-label="삭제" onClick={() => doDelete(full, entry.name, bump)}><WorkbenchIcon name="trash" /></button>
            </RowActions>
          </div>
        )
      })}
    </>
  )
}

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// ── OS-like file operations (reuse existing REST endpoints) ──
async function doRename(fullPath: string, name: string, onDone: () => void) {
  // The prompt's field is one short line; its message shows the name whole.
  const nn = window.prompt(`새 이름\n\n지금 이름: ${name}`, name)?.trim()
  if (!nn || nn === name) return
  const parent = fullPath.slice(0, fullPath.length - name.length)  // keeps trailing '/'
  const res = await api.rename(fullPath, parent + nn)
  if (res?.ok !== false) onDone()
}
async function doDelete(fullPath: string, name: string, onDone: () => void) {
  if (!window.confirm(`삭제: ${name}\n되돌릴 수 없습니다.`)) return
  const res = await api.delete(fullPath)
  if (res?.ok !== false) onDone()
}
async function doMkdir(parentPath: string, onDone: () => void) {
  const nn = window.prompt(`새 폴더 이름 (${parentPath.split('/').pop() || parentPath} 안에)`)?.trim()
  if (!nn) return
  const res = await api.mkdir(`${parentPath}/${nn}`)
  if (res?.ok !== false) onDone()
}

// Small action buttons shown on hover for a tree row.
function RowActions({ children }: { children: React.ReactNode }) {
  return <span className="tree-actions" onClick={(e) => e.stopPropagation()}>{children}</span>
}

interface Props {
  initialPath: string
  onClose: () => void
}

export function FilePanel({ initialPath, onClose }: Props) {
  const [path, setPath] = useState(initialPath)
  const [pathInput, setPathInput] = useState(initialPath)
  const [entries, setEntries] = useState<FileEntry[]>([])
  const [loading, setLoading] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const key = 'agentboard.treeScroll:' + initialPath
    let desired = Number(localStorage.getItem(key)) || 0
    let restoring = true
    const restore = () => {
      if (!restoring) return
      el.scrollTop = desired
      if (el.scrollHeight - el.clientHeight >= desired) restoring = false
    }
    const observer = new MutationObserver(restore)
    observer.observe(el, {childList: true, subtree: true})
    const save = () => { if (!restoring) localStorage.setItem(key, String(el.scrollTop)) }
    const interact = () => { restoring = false }
    el.addEventListener('scroll', save)
    el.addEventListener('wheel', interact)
    el.addEventListener('touchstart', interact)
    restore()
    return () => { observer.disconnect(); el.removeEventListener('scroll', save); el.removeEventListener('wheel', interact); el.removeEventListener('touchstart', interact) }
  }, [initialPath])
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { setPath(initialPath); setPathInput(initialPath) }, [initialPath])
  useEffect(() => { loadDir(path) }, [path])

  async function loadDir(dir: string) {
    setLoading(true)
    try {
      const res = await api.files(dir)
      setEntries(res.entries || [])
      const resolved = res.path || dir
      setPath(resolved)
      setPathInput(resolved)
    } catch { /* */ }
    setLoading(false)
  }

  const atRoot = path === initialPath || path === initialPath + '/'

  function goParent() {
    if (atRoot) return
    const parent = path.replace(/\/[^/]+\/?$/, '') || '/'
    setPath(parent.length >= initialPath.length ? parent : initialPath)
  }

  const ownerKey = useStore(viewerKey)
  // A phone shows one thing at a time: the panel closes for the file.
  const open = (full: string, size?: number) => leaveFirst(() => { if (window.innerWidth <= 768) onClose() }, () => void openPath(full, ownerKey, size))
  const openDiffTab = useStore(s => s.openDiffTab)

  async function newFile() {
    const name = window.prompt('새 파일 이름')?.trim()
    if (!name) return
    const full = `${initialPath.replace(/\/$/, '')}/${name}`
    const res = await api.writeFile(full, '', '')
    if (res?.ok === false) return
    bump()
    open(full)
  }

  async function showDiff() {
    const r = await api.gitDiff(initialPath)
    if (!r?.isRepo) { alert('이 폴더는 git 저장소가 아닙니다.'); return }
    const fname = (initialPath.split('/').filter(Boolean).pop() || initialPath) + (r.truncated ? ' (일부)' : '')
    openDiffTab(initialPath, fname, r.diff || '')
  }

  const [refresh, setRefresh] = useState(0)
  const bump = useCallback(() => setRefresh((n) => n + 1), [])

  // Uploads run in the page's queue (transfers.ts), so closing this panel or
  // switching workspace doesn't stop them; the tree reloads as each one lands.
  const landed = useTransfers(s => s.landed)
  useEffect(() => { if (landed) bump() }, [landed])
  const pickDir = useRef(initialPath)
  const pick = (dir: string) => { pickDir.current = dir; fileInputRef.current?.click() }
  function handleUpload(ev: React.ChangeEvent<HTMLInputElement>) {
    if (ev.target.files?.length) upload(pickDir.current, ev.target.files)
    ev.target.value = ''
  }

  // Files dragged over the tree go to the folder under the pointer (a file's
  // row means its folder), anywhere else in the panel to the workspace folder.
  const [dropDir, setDropDir] = useState<string | null>(null)
  const dirAt = (e: React.DragEvent) => (e.target as Element).closest?.('[data-dir]')?.getAttribute('data-dir') || initialPath
  const onDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    const dir = dirAt(e)
    if (dir !== dropDir) setDropDir(dir)
  }
  const onDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropDir(null)
  }
  const onDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    setDropDir(null)
    const items = [...e.dataTransfer.items]
    const files = [...e.dataTransfer.files].filter((_, i) => !items[i]?.webkitGetAsEntry?.()?.isDirectory)
    if (files.length < e.dataTransfer.files.length) useToasts.getState().push('폴더는 올릴 수 없습니다. 압축하거나 안의 파일을 골라 올려 주세요.')
    upload(dirAt(e), files)
  }

  const folder = path.split('/').filter(Boolean).pop() || '/'

  // ── Tree view (panel, not fullscreen) ──
  return (
    <div
      className={`file-panel ${dropDir ? 'drag-over' : ''}`}
      data-file-drop
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="fp-header">
        <div className="fp-folder" title={path}><WorkbenchIcon name="folder" />{folder}</div>
        <button className="fv-btn" onClick={bump} title="파일 목록 새로고침" aria-label="파일 목록 새로고침"><WorkbenchIcon name="refresh" /></button>
        <button className="fv-btn" onClick={showDiff} title="변경사항 (git diff)" aria-label="변경사항"><WorkbenchIcon name="diff" /></button>
        <button className="fv-btn" onClick={newFile} title="새 파일" aria-label="새 파일"><WorkbenchIcon name="file-plus" /></button>
        <button className="fv-btn file-newfolder-btn" onClick={() => doMkdir(initialPath, bump)} title="새 폴더" aria-label="새 폴더"><WorkbenchIcon name="folder-plus" /></button>
        <button className="fv-btn file-upload-btn" onClick={() => pick(initialPath)} title="이 워크스페이스 폴더에 파일 올리기 (폴더에 바로 올리려면 폴더 줄의 올리기 단추, 또는 파일을 그 폴더에 끌어다 놓기)" aria-label="파일 올리기"><WorkbenchIcon name="upload" /></button>
        <button className="fv-btn fp-close" onClick={onClose} title="닫기" aria-label="파일 탐색기 닫기"><WorkbenchIcon name="close" /></button>
        <input ref={fileInputRef} type="file" multiple style={{ display: 'none' }} onChange={handleUpload} />
      </div>
      {dropDir && <div className="fp-drop-overlay">놓으면 「{dropDir.split('/').filter(Boolean).pop() || dropDir}」 폴더에 올립니다</div>}
      <div ref={listRef} className="file-list" data-dir={initialPath}>
        <TreeDir dirPath={initialPath} name={folder} depth={0} refresh={refresh} bump={bump} onUpload={pick} dropDir={dropDir} onFileClick={(fullPath, entry) => open(fullPath, entry.size)} />
      </div>
    </div>
  )
}
