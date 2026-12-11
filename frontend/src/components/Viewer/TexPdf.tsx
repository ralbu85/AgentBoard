import {useEffect, useRef, useState} from 'react'
import type {PDFPageProxy} from 'pdfjs-dist'
import {PdfViewer} from '../PdfViewer'
import type {ViewerTab} from '../../store'
import {quietJson} from './docSync'

/** A LaTeX file's rendered view: the PDF made from its document (beside the
 *  main file, `/api/tex-project`), followed as it is recompiled. A click on the
 *  PDF opens that line of the source, and a line of the source (`target`) is
 *  shown in the PDF, both through the SyncTeX map TeX writes with the PDF
 *  (`/api/synctex/*`). Without a current map nothing moves; the reason shows. */

interface Project { root: string; pdf: string; exists: boolean; synctex: 'ok' | 'missing' | 'stale' }
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const WHY: Record<string, string> = {
  missing: '이 PDF에는 위치표가 없어 원본과 연결되지 않습니다. 다시 컴파일하면 연결됩니다.',
  stale: '이 PDF는 위치표와 다른 컴파일에서 나왔습니다. 다시 컴파일하면 연결됩니다.',
  edited: '원본이 PDF를 만든 뒤에 바뀌어 줄이 어긋났을 수 있습니다. 다시 컴파일하면 연결됩니다.',
  outside: '이 부분은 원본 tex에 없는 글입니다(참고문헌 목록, 양식이 넣은 머리글 등).',
  none: '이 자리에 해당하는 원본을 위치표에서 찾지 못했습니다.',
}

export function TexPdf({tab, target, viewState, onViewChange, onSource}: {
  tab: ViewerTab
  target?: {line: number; seq: number}   // a line of this source to show in the PDF
  viewState?: ViewerTab['viewState']
  onViewChange?: (view: NonNullable<ViewerTab['viewState']>) => void
  onSource: (file: string, line: number) => void
}) {
  const [project, setProject] = useState<Project | null>(null)
  const [failed, setFailed] = useState(false)
  const [pages, setPages] = useState<PDFPageProxy[]>([])
  // Where the PDF is and whether its map is current: asked again whenever the PDF
  // is read again (a recompile), and every few seconds until it exists.
  useEffect(() => {
    let alive = true, timer = 0
    const look = async () => {
      const found: Project | null = await quietJson(`/api/tex-project?path=${encodeURIComponent(tab.path)}`).catch(() => null)
      if (!alive) return
      setFailed(!found?.pdf)
      if (!found?.pdf) return
      setProject(found)
      if (!found.exists) timer = window.setTimeout(look, 3000)
    }
    void look()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [tab.path, pages])

  const [note, setNote] = useState('')
  const noteTimer = useRef(0)
  const say = (text: string) => {
    setNote(text); window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote(''), 4000)
  }
  useEffect(() => () => window.clearTimeout(noteTimer.current), [])
  const ask = async (url: string) => {
    const res = await fetch(url, {credentials: 'include'}).catch(() => null)
    const data = await res?.json().catch(() => null)
    if (!res?.ok) { say(WHY[data?.error] || '위치표를 읽지 못했습니다.'); return null }
    return data
  }

  const pick = async (page: number, x: number, y: number) => {
    if (!project) return
    const found = await ask(`/api/synctex/edit?pdf=${encodeURIComponent(project.pdf)}&page=${page}&x=${x.toFixed(2)}&y=${y.toFixed(2)}`)
    if (found) onSource(found.file, found.line)
  }

  const [show, setShow] = useState<{page: number; boxes: [number, number, number, number][]; seq: number}>()
  useEffect(() => {
    if (!target || !project?.exists) return
    void ask(`/api/synctex/view?pdf=${encodeURIComponent(project.pdf)}&file=${encodeURIComponent(tab.path)}&line=${target.line}`).then(found => {
      const boxes: {page: number; h: number; v: number; W: number; H: number}[] = found?.boxes || []
      if (!boxes.length) return
      const page = boxes[0].page
      // A box's v is its baseline; its text rises H above it and hangs a little below.
      setShow({page, seq: target.seq, boxes: boxes.filter(b => b.page === page).map(b => [b.h, b.v - b.H, b.W, b.H * 1.3])})
    })
  }, [target?.seq])

  if (failed) return <div className="tex-pdf-note">이 파일로 만든 PDF를 찾지 못했습니다.</div>
  if (!project) return <div className="tex-pdf-note">PDF를 찾는 중…</div>
  if (!project.exists) return <div className="tex-pdf-note"><b>{nameOf(project.pdf)}</b>가 아직 없습니다. 컴파일하면 여기에 나타납니다.</div>
  return <div className="tex-pdf">
    {project.synctex !== 'ok' && <div className="tex-sync-note" role="status">{WHY[project.synctex]}</div>}
    <PdfViewer url={`/api/file-raw?path=${encodeURIComponent(project.pdf)}`} path={project.pdf} viewState={viewState} onViewChange={onViewChange}
      onPick={(page, x, y) => void pick(page, x, y)} show={show} onPages={setPages}/>
    {note && <div className="tex-sync-toast" role="status">{note}</div>}
  </div>
}
