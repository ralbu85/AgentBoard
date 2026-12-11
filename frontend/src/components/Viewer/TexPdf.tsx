import {useEffect, useState} from 'react'
import {PdfViewer} from '../PdfViewer'
import type {ViewerTab} from '../../store'
import {quietJson} from './docSync'

/** A LaTeX file's rendered view: the PDF made from its document (beside the
 *  main file, `/api/tex-project`), followed as it is recompiled. */

interface Project { root: string; pdf: string; exists: boolean }
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function TexPdf({tab, viewState, onViewChange}: {
  tab: ViewerTab
  viewState?: ViewerTab['viewState']
  onViewChange?: (view: NonNullable<ViewerTab['viewState']>) => void
}) {
  const [project, setProject] = useState<Project | null>(null)
  const [failed, setFailed] = useState(false)
  // Where the PDF is; until it exists (never compiled), asked again every few seconds.
  useEffect(() => {
    let alive = true, timer = 0
    const ask = async () => {
      const found: Project | null = await quietJson(`/api/tex-project?path=${encodeURIComponent(tab.path)}`).catch(() => null)
      if (!alive) return
      setFailed(!found?.pdf)
      if (!found?.pdf) return
      setProject(found)
      if (!found.exists) timer = window.setTimeout(ask, 3000)
    }
    void ask()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [tab.path])

  if (failed) return <div className="tex-pdf-note">이 파일로 만든 PDF를 찾지 못했습니다.</div>
  if (!project) return <div className="tex-pdf-note">PDF를 찾는 중…</div>
  if (!project.exists) return <div className="tex-pdf-note"><b>{nameOf(project.pdf)}</b>가 아직 없습니다. 컴파일하면 여기에 나타납니다.</div>
  return <div className="tex-pdf">
    <PdfViewer url={`/api/file-raw?path=${encodeURIComponent(project.pdf)}`} path={project.pdf} viewState={viewState} onViewChange={onViewChange}/>
  </div>
}
