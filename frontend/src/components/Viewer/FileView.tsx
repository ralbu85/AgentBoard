import {lazy, Suspense, useEffect, useState} from 'react'
import {createPortal} from 'react-dom'
import type {ViewerTab} from '../../store'
import {kindOfTab} from '../../fileKinds'
import {downloadFile} from '../../transfers'
import {KindMark} from '../KindMark'
import {WorkbenchIcon} from '../WorkbenchIcon'
import {DataTable} from './DataTable'
import {quietJson, useFileChanges} from './docSync'
import {AUDIO, HANGUL, OFFICE_DOCS, VIDEO, extOf} from './openFile'
import {officeKindOf} from './officeKinds'
import {PdfViewer} from '../PdfViewer'

// The engines load only with their first file: the Hangul one (rhwp: 0.6 MB of
// script, 29 MB of WebAssembly) and BetterOffice's, one per format.
const HwpView = lazy(() => import('./HwpView').then(m => ({default: m.HwpView})))
const OfficeEditor = lazy(() => import('./OfficeEditor'))

/** A file the app shows but doesn't edit as text: audio and video play; a
 *  Hangul document is drawn and edited by rhwp (HwpView); a Word, Excel or
 *  PowerPoint file opens in BetterOffice's editor (OfficeEditor), or shows its
 *  text and tables where that can't open it (`/api/office-preview`); anything
 *  else says what it is. Each has the download and follows the file when it
 *  changes on disk. */

const TEXT_MAX = 10 * 1024 * 1024

const size = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB`
  : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`

export function FileView({tab, ownerKey}: {tab: ViewerTab; ownerKey: string}) {
  const ext = extOf(tab.name)
  if (HANGUL.has(ext)) return <Suspense fallback={<div className="viewer-empty">한글 엔진을 불러오는 중…</div>}>
    <HwpView tab={tab} fallback={ext === 'hwp' ? () => <PrintedView tab={tab}/> : undefined}/>
  </Suspense>
  const office = OFFICE_DOCS.has(ext) && officeKindOf(tab.name)
  if (office) return <Suspense fallback={<div className="viewer-empty">편집기를 불러오는 중…</div>}>
    <OfficeEditor tab={tab} ownerKey={ownerKey} kind={office} fallback={note => <PlainFileView tab={tab} note={note}/>}/>
  </Suspense>
  return <PlainFileView tab={tab}/>
}

/** An .hwp rhwp can't draw, as LibreOffice prints it, in the PDF viewer
 *  (pages, find, links, memos). The first look at a version converts it (a few
 *  seconds). */
function PrintedView({tab}: {tab: ViewerTab}) {
  const changes = useFileChanges(tab.path.startsWith('/') ? tab.path : undefined)
  const [state, setState] = useState<'converting' | 'ready' | {error: string}>('converting')
  useEffect(() => {
    let alive = true
    void fetch(`/api/office-pdf?path=${encodeURIComponent(tab.path)}&check=1`, {credentials: 'include'})
      .then(async res => { const data = await res.json().catch(() => null); return data?.ok ? 'ready' as const : {error: data?.error || '변환하지 못했습니다.'} })
      .catch(() => ({error: '변환하지 못했습니다. 연결을 확인해 주세요.'}))
      .then(next => { if (alive) setState(next) })
    return () => { alive = false }
  }, [tab.path, changes])
  if (state === 'ready') return <PdfViewer key={changes} url={`/api/office-pdf?path=${encodeURIComponent(tab.path)}&_v=${changes}`} path={tab.path} mark={<KindMark kind={kindOfTab(tab)}/>}/>
  if (state === 'converting') return <div className="viewer-empty">LibreOffice로 PDF를 만드는 중…</div>
  return <PlainFileView tab={tab} note={state.error}/>
}

function PlainFileView({tab, note}: {tab: ViewerTab; note?: string}) {
  const ext = extOf(tab.name)
  const changes = useFileChanges(tab.path.startsWith('/') ? tab.path : undefined)
  const url = changes ? `${tab.content}&_v=${changes}` : tab.content
  const [stat, setStat] = useState<{size: number; modified: number} | null>(null)
  const [slot, setSlot] = useState<HTMLSpanElement | null>(null)   // a book's sheets, in the toolbar row
  useEffect(() => {
    let alive = true
    void quietJson(`/api/file-stat?path=${encodeURIComponent(tab.path)}`).catch(() => null)
      .then(s => { if (alive && typeof s?.size === 'number') setStat({size: s.size, modified: s.modified}) })
    return () => { alive = false }
  }, [tab.path, changes])
  // An Office file its editor couldn't open: its tables and text (office.py)
  const read = !!note && ['docx', 'xlsx', 'xlsm', 'pptx', 'xls', 'ods'].includes(ext)
  const body = VIDEO.has(ext) ? <div className="file-media"><video src={url} controls preload="metadata"/></div>
    : AUDIO.has(ext) ? <div className="file-media"><audio src={url} controls preload="metadata"/></div>
    : read ? <OfficeView path={tab.path} version={changes} slot={slot}/>
    : <div className="viewer-empty file-note">
      <p>{note || (stat && stat.size > TEXT_MAX ? '10MB가 넘는 파일이라 편집기로 열지 않습니다.'
        : '글자로 된 파일이 아니라 미리 볼 수 없습니다.')}</p>
      <button className="btn" onClick={() => downloadFile(tab.path)}><WorkbenchIcon name="download"/>내려받기</button>
    </div>
  return <div className="file-view">
    <div className="doc-toolbar">
      <KindMark kind={kindOfTab(tab)}/>
      <span className="doc-lint" ref={setSlot}/>
      {stat && <span className="doc-note" title={new Date(stat.modified * 1000).toLocaleString()}>{size(stat.size)}</span>}
      {note && read && <span className="doc-note">{note}</span>}
      <div className="doc-extras"/>
      <button className="doc-tool with-icon" onClick={() => downloadFile(tab.path)} title="이 파일을 내려받습니다"><WorkbenchIcon name="download"/>내려받기</button>
    </div>
    <div className="file-view-body">{body}</div>
  </div>
}

type Block = {kind: 'heading'; level: number; text: string} | {kind: 'paragraph'; text: string} | {kind: 'table'; rows: string[][]}
type Office = {kind: 'sheets'; sheets: {name: string; rows: string[][]; more: boolean}[]}
  | {kind: 'blocks'; blocks: Block[]} | {kind: 'slides'; slides: {paragraphs: string[]}[]}

function OfficeView({path, version, slot}: {path: string; version: number; slot: HTMLElement | null}) {
  const [doc, setDoc] = useState<Office | {error: string} | null>(null)
  const [sheet, setSheet] = useState(0)
  useEffect(() => {
    let alive = true
    void fetch(`/api/office-preview?path=${encodeURIComponent(path)}`, {credentials: 'include'})
      .then(async res => { const data = await res.json().catch(() => null); return res.ok && data ? data : {error: data?.error || '파일을 읽지 못했습니다.'} })
      .catch(() => ({error: '파일을 읽지 못했습니다. 연결을 확인해 주세요.'}))
      .then(data => { if (alive) setDoc(data) })
    return () => { alive = false }
  }, [path, version])
  if (!doc) return <div className="viewer-empty">읽는 중…</div>
  if ('error' in doc) return <div className="viewer-empty">{doc.error}</div>
  if (doc.kind === 'sheets') {
    const shown = doc.sheets[Math.min(sheet, doc.sheets.length - 1)]
    if (!shown) return <div className="viewer-empty">시트가 없습니다.</div>
    return <>
      {slot && doc.sheets.length > 1 && createPortal(<div className="doc-modes" role="group" aria-label="시트">
        {doc.sheets.map((s, i) => <button key={i} aria-pressed={s === shown} onClick={() => setSheet(i)}>{s.name}</button>)}
      </div>, slot)}
      <DataTable rows={shown.rows} more={shown.more} note="수식이 아니라 마지막으로 저장된 값입니다."/>
    </>
  }
  if (doc.kind === 'slides') return <div className="office-doc">
    {doc.slides.map((slide, i) => <section key={i} className="office-slide" aria-label={`슬라이드 ${i + 1}`}>
      <span className="office-slide-number">{i + 1}</span>
      {slide.paragraphs.length ? slide.paragraphs.map((p, k) => k === 0 ? <h3 key={k}>{p}</h3> : <p key={k}>{p}</p>) : <p className="muted">글자 없음</p>}
    </section>)}
  </div>
  return <article className="office-doc md-rendered">
    {doc.blocks.map((b, i) => b.kind === 'heading'
      ? (b.level <= 1 ? <h1 key={i}>{b.text}</h1> : b.level === 2 ? <h2 key={i}>{b.text}</h2> : <h3 key={i}>{b.text}</h3>)
      : b.kind === 'table' ? <table key={i}><tbody>{b.rows.map((row, r) => <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>)}</tbody></table>
      : b.text.trim() ? <p key={i}>{b.text}</p> : null)}
  </article>
}
