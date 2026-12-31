import {useEffect, useRef, useState} from 'react'
import {useClosedFiles} from '../../closedFiles'
import {kindOfName, kindOfTab} from '../../fileKinds'
import {useStore, viewerKey, type ViewerTab} from '../../store'
import {FileName} from '../FileName'
import {KindMark} from '../KindMark'
import {leaveFirst} from '../Slide'
import {fromWorkspace} from '../Terminal/fileNames'
import {showBeside, useInView} from '../Viewer/inView'
import {openPath} from '../Viewer/openFile'
import {WorkbenchIcon} from '../WorkbenchIcon'

const NO_TABS: ViewerTab[] = [], FOLDED = 'agentboard.openFiles.folded'
const folderOf = (path: string, cwd: string) => fromWorkspace(path, cwd).split('/').slice(0, -1).join('/')

/** The files that can close without losing anything from view: none a pane shows, none with unsaved work. */
export const closable = (tabs: ViewerTab[], activeId: string | null, inView: string[]) =>
  tabs.filter(tab => tab.type !== 'terminal' && !tab.dirty && tab.id !== activeId && !inView.includes(tab.id))

/** The workspace's open files, down the side where there is room for all of them:
 *  a pane's strip holds two or three. In the strip's order, so a file stays where
 *  it was; what the panes show is marked. */
export function OpenFiles({onPick}: {onPick: () => void}) {
  const key = useStore(viewerKey), cwd = useStore(s => s.workspaceCwd) || ''
  const tabs = useStore(s => s._viewerState[key]?.tabs) || NO_TABS, activeId = useStore(s => s._viewerState[key]?.activeTabId) || null
  const inView = useInView(s => s.ids)
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED) === '1')
  const list = useRef<HTMLDivElement>(null)
  const files = tabs.filter(tab => tab.type !== 'terminal'), rest = closable(tabs, activeId, inView)
  const twice = (name: string) => files.filter(file => file.name === name).length > 1
  const {closeTab, setActiveTab} = useStore.getState()
  useEffect(() => { list.current?.querySelector('[aria-current=true]')?.scrollIntoView?.({block: 'nearest'}) }, [activeId, folded])
  const fold = () => { localStorage.setItem(FOLDED, folded ? '' : '1'); setFolded(!folded) }
  return <section className="open-files" aria-label="열린 파일">
    {files.length > 0 && <div className="open-files-head">
      <button className="open-files-fold" aria-expanded={!folded} onClick={fold}><span className={`tree-arrow ${folded ? '' : 'open'}`}><WorkbenchIcon name="chevron-right" /></span>열린 파일 <span>{files.length}</span></button>
      {rest.length > 0 && <button className="btn btn-xs" title="지금 화면에 보이는 파일과 수정 중인 파일은 남습니다. 닫은 파일은 아래에서 다시 열 수 있습니다." onClick={() => rest.forEach(tab => closeTab(tab.id))}>안 보는 {rest.length}개 닫기</button>}
    </div>}
    <div ref={list} className="open-files-list">
      {!folded && files.map(tab => <div key={tab.id} className={`open-file ${tab.id === activeId ? 'active' : inView.includes(tab.id) ? 'in-view' : ''}`}
        draggable onDragStart={event => { document.body.classList.add('dragging-viewer-tab'); event.dataTransfer.setData('application/agentboard-tab', tab.id); event.dataTransfer.effectAllowed = 'move' }}
        onDragEnd={() => document.body.classList.remove('dragging-viewer-tab')}
        // The wheel button closes it, as on its tab.
        onMouseDown={event => { if (event.button === 1) event.preventDefault() }} onAuxClick={event => { if (event.button === 1) closeTab(tab.id) }}>
        <button className="open-file-name" aria-current={tab.id === activeId} data-tip={`${tab.name}\n${tab.path}`} onClick={() => leaveFirst(onPick, () => setActiveTab(tab.id))}>
          <KindMark kind={kindOfTab(tab)} />
          <span><span className="name-line"><FileName name={tab.name} />{tab.dirty && <span className="vtab-dirty" aria-label="수정 중"> ●</span>}</span>{twice(tab.name) && <small>{folderOf(tab.path, cwd) || '워크스페이스 폴더'}</small>}</span>
        </button>
        {!inView.includes(tab.id) && inView.length > 0 && <button className="open-file-act open-file-beside" title="지금 보는 것 옆에 나란히 보기" aria-label={`${tab.name} 옆에 보기`} onClick={() => showBeside(tab.id)}><WorkbenchIcon name="split-right" /></button>}
        <button className="open-file-act" title="닫기" aria-label={`${tab.name} 닫기`} onClick={() => closeTab(tab.id)}><WorkbenchIcon name="close" /></button>
      </div>)}
      {!folded && <ClosedFiles onPick={onPick} />}
    </div>
  </section>
}

/** What was closed last here, to open again. Shut until asked for. */
export function ClosedFiles({onPick}: {onPick: () => void}) {
  const key = useStore(viewerKey), cwd = useStore(s => s.workspaceCwd) || '', tabs = useStore(s => s._viewerState[key]?.tabs) || NO_TABS
  const [open, setOpen] = useState(false)
  const closed = useClosedFiles(key).filter(file => !tabs.some(tab => tab.path === file.path))
  if (!closed.length) return null
  return <div className="closed-files">
    <button className="open-files-fold" aria-expanded={open} onClick={() => setOpen(!open)}><span className={`tree-arrow ${open ? 'open' : ''}`}><WorkbenchIcon name="chevron-right" /></span>최근에 닫은 파일 <span>{closed.length}</span></button>
    {open && closed.map(file => <div className="open-file" key={file.path}><button className="open-file-name" data-tip={`${file.name}\n${file.path}`} data-warm-file={file.path} onClick={() => void openPath(file.path, key).then(opened => { if (opened) onPick() })}>
      <KindMark kind={kindOfName(file.name)} /><span><span className="name-line"><FileName name={file.name} /></span>{folderOf(file.path, cwd) && <small>{folderOf(file.path, cwd)}</small>}</span>
    </button></div>)}
  </div>
}
