import {lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode} from 'react'
import type {XlsxPluginSelection} from '@betteroffice/xlsx-react'
import type {ViewerTab} from '../../store'
import {kindOfTab} from '../../fileKinds'
import {KindMark} from '../KindMark'
import {DocumentBanner, ModeSwitch, SaveBadge, useDocMode, type DocMode} from './DocSurface'
import {useDocumentFile, type DocumentExport} from './documentFile'
import {marksKey} from './changeMarks'
import {isLegacyOffice, type OfficeKind} from './officeKinds'

/** A Word, Excel or PowerPoint file in BetterOffice's editor (Apache-2.0,
 *  Rust compiled to WebAssembly, run in a worker): 보기 reads it as laid out,
 *  편집 edits it with the editor's own toolbar. The tab owns the file
 *  (`useDocumentFile`): the editor's export goes back over it a moment after an
 *  edit, and the first write keeps the original. An old format (.doc, .ppt,
 *  .xls…) opens read-only through LibreOffice's OOXML copy; a file the editor
 *  can't open shows its text (`fallback`). Each format's engine loads with its
 *  first file. A new version from disk (an agent's write) opens a new editor
 *  where the reader was (`OfficePlace`); Word marks what it changed
 *  (`docxChanges`), with ↑ ↓ 확인 in this toolbar. */

/** Where the reader is in a document: Word's page, a deck's slide, a workbook's sheet and selection. */
export type OfficePlace = {page: number} | {slide: number}
  | {sheet: string; sheetIndex: number; cells: NonNullable<XlsxPluginSelection>['cells']}

/** What a format's pane gets from the tab. */
export interface OfficePaneProps {
  bytes: Uint8Array
  name: string
  readOnly: boolean
  /** Where the reader was when the last version was replaced; the pane opens there. */
  place: OfficePlace | null
  /** How to read where the reader is now (null when the pane can't). */
  onPlace: (read: (() => OfficePlace | null) | null) => void
  onEdit: () => void
  onExport: (exporter: DocumentExport | null) => void
  onSaveKey: () => void
  /** The file couldn't be opened (later errors the pane reports itself). */
  onFail: (message: string) => void
  /** The tab's key for what changed outside it (changeMarks). */
  marksKey: string
  /** The toolbar's place for the pane's own controls. */
  toolbar: HTMLElement | null
}

const LOAD = {
  docx: () => import('./officeDocx'),
  xlsx: () => import('./officeXlsx'),
  pptx: () => import('./officePptx'),
}
const PANES: Record<OfficeKind, React.LazyExoticComponent<(props: OfficePaneProps) => ReactNode>> = {
  docx: lazy(LOAD.docx),
  xlsx: lazy(LOAD.xlsx),
  pptx: lazy(LOAD.pptx),
}
const NAMES: Record<OfficeKind, string> = {docx: '워드', xlsx: '엑셀', pptx: '파워포인트'}
// An export holds the editor's worker in one piece (0.1–0.5 s for a letter) and keys typed
// meanwhile wait for it, so it waits for a longer pause than typing's; a request sent to an
// agent saves at once (agentRequests), so the agent reads what the reader sees.
const SAVE_IDLE = 4000
const TITLES: Partial<Record<DocMode, string>> = {
  view: '읽기만 합니다',
  edit: '편집기의 도구로 고칩니다. 고친 내용은 잠시 뒤 저장되고, 처음 저장할 때 원본을 따로 보관합니다',
}

export default function OfficeEditor({tab, ownerKey, kind, fallback}: {tab: ViewerTab; ownerKey: string; kind: OfficeKind; fallback: (note: string) => ReactNode}) {
  const legacy = isLegacyOffice(tab.name)
  const writable = !legacy && tab.path.startsWith('/')
  const [mode, setMode] = useDocMode(`office-${kind}`, ['view', 'edit'])
  const editing = writable && mode === 'edit'
  const place = useRef<OfficePlace | null>(null)
  const readPlace = useRef<(() => OfficePlace | null) | null>(null)
  const onPlace = useCallback((read: (() => OfficePlace | null) | null) => { readPlace.current = read }, [])
  const notePlace = () => {
    try { place.current = readPlace.current?.() ?? place.current } catch { /* the editor is going away */ }
  }
  const doc = useDocumentFile(tab, {writable, idle: SAVE_IDLE, source: legacy ? `/api/office-convert?path=${encodeURIComponent(tab.path)}` : undefined, beforeReplace: notePlace})
  const [failed, setFailed] = useState('')
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  const Pane = PANES[kind]
  // The editor's code (megabytes) loads while the file is read, not after it.
  useEffect(() => { void LOAD[kind]().catch(() => {}) }, [kind])

  const change = async (next: DocMode) => {
    if (next === mode) return
    if (editing) {
      const res = await doc.save()
      if (!res.ok && !window.confirm(`저장하지 못했습니다: ${res.error || ''}\n고친 내용을 두고 보기로 바꿀까요?`)) return
    }
    setMode(next)
  }

  if (failed) return <>{fallback(`${NAMES[kind]} 편집기가 이 파일을 열지 못했습니다 (${failed}). 대신 글자만 보여 줍니다.`)}</>
  if (doc.loadError) return <>{fallback(doc.loadError)}</>
  return <div className="office-view">
    <div className="doc-toolbar">
      <KindMark kind={kindOfTab(tab)}/>
      {writable && <ModeSwitch modes={['view', 'edit']} mode={editing ? 'edit' : 'view'} onChange={m => void change(m)} titles={TITLES}/>}
      {legacy && <span className="doc-note" title="LibreOffice로 새 형식으로 바꿔 보여 줍니다. 고치려면 새 형식(.docx, .xlsx, .pptx)으로 저장한 파일을 여세요">예전 형식이라 읽기만 합니다</span>}
      <div className="doc-extras" ref={setToolbar}/>
      {doc.backup && <span className="doc-note" title={`처음 저장하기 전의 파일을 여기 두었습니다: ${doc.backup}`}>원본 보관됨</span>}
      {writable ? <SaveBadge state={doc.state} error={doc.error}/> : <span className="doc-save">읽기 전용</span>}
    </div>
    <DocumentBanner doc={doc}/>
    <div className="office-body">
      {!doc.file ? <div className="viewer-empty">{legacy ? 'LibreOffice로 새 형식으로 바꾸는 중…' : '문서를 읽는 중…'}</div>
        : <Suspense fallback={<div className="viewer-empty">{NAMES[kind]} 편집기를 불러오는 중…</div>}>
          <Pane key={doc.file.key} bytes={doc.file.bytes} name={tab.name} readOnly={!editing}
            place={place.current} onPlace={onPlace} onEdit={doc.edited} onExport={doc.setExport} onSaveKey={() => void doc.save()}
            onFail={setFailed} marksKey={marksKey(ownerKey, tab.id)} toolbar={toolbar}/>
        </Suspense>}
    </div>
  </div>
}
