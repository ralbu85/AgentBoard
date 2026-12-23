import {useEffect, useState} from 'react'
import { WorkbenchIcon } from './WorkbenchIcon'
import { WholeName } from './FileName'
import {activeUploads, cancelAll, cancelUpload, clearFinished, retryUpload, settleExisting, useTransfers, type Upload} from '../transfers'
import {useToasts} from '../toasts'

const size = (bytes: number) => bytes < 1024 ** 2 ? `${Math.max(1, Math.round(bytes / 1024))} KB`
  : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`
const folder = (dir: string) => dir.split('/').filter(Boolean).pop() || dir
const STATUS: Record<Upload['status'], string> = {
  waiting: '대기', sending: '올리는 중', retrying: '연결 대기', exists: '같은 이름 있음', done: '완료', failed: '실패', canceled: '취소됨',
}

/** Every upload of this page in one place, whichever panel or workspace started it. */
export function Transfers() {
  const uploads = useTransfers(s => s.uploads)
  const [open, setOpen] = useState(false)
  const active = uploads.filter(u => u.status === 'waiting' || u.status === 'sending' || u.status === 'retrying')
  const asking = uploads.some(u => u.status === 'exists' || u.status === 'failed')

  useEffect(() => {
    // Leaving the page is the one thing that stops an upload.
    const leave = (event: BeforeUnloadEvent) => { if (activeUploads().length) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', leave)
    return () => window.removeEventListener('beforeunload', leave)
  }, [])
  useDropGuard()

  if (!uploads.length) return null
  const total = active.reduce((n, u) => n + u.size, 0)
  const sent = active.reduce((n, u) => n + u.sent + u.piece, 0)
  const percent = total ? Math.floor(sent / total * 100) : 100
  const done = uploads.filter(u => u.status === 'done').length
  return <div className="toast toast-info transfers" role="status">
    <div className="transfers-head">
      <button className="transfers-toggle" aria-expanded={open || asking} onClick={() => setOpen(!open)}>
        {active.length ? `업로드 ${active.length}개 남음 · ${percent}%` : `업로드 끝 · 완료 ${done}개`}{asking && ' · 확인 필요'}
      </button>
      {active.length ? <button className="btn btn-xs" onClick={() => { if (confirm(`올리는 중인 파일 ${active.length}개를 모두 취소할까요?`)) cancelAll() }}>모두 취소</button>
        : <button className="btn btn-xs" onClick={clearFinished}>닫기</button>}
    </div>
    {active.length > 0 && <div className="transfers-bar"><span style={{width: `${percent}%`}}/></div>}
    {(open || asking) && <ul className="transfers-list">
      {uploads.map(u => <li key={u.id} className={`transfer transfer-${u.status}`}>
        <div className="transfer-line">
          <span className="transfer-name" title={u.path || `${u.dir}/${u.name}`}><WholeName name={u.name}/></span>
          <span className="transfer-where">→ {folder(u.dir)}</span>
          <span className="transfer-state">{STATUS[u.status]}{u.status === 'sending' && u.size ? ` ${Math.floor((u.sent + u.piece) / u.size * 100)}%` : ''} · {size(u.size)}</span>
          {(u.status === 'waiting' || u.status === 'sending' || u.status === 'retrying') && <button className="transfer-x" title="이 파일 취소" aria-label="이 파일 취소" onClick={() => cancelUpload(u.id)}><WorkbenchIcon name="close" /></button>}
        </div>
        {u.status === 'exists' && <div className="transfer-ask">
          <button className="btn btn-xs" onClick={() => settleExisting(u.id, 'replace')}>덮어쓰기</button>
          <button className="btn btn-xs" onClick={() => settleExisting(u.id, 'keep')}>둘 다 두기</button>
          <button className="btn btn-xs" onClick={() => settleExisting(u.id, 'skip')}>건너뛰기</button>
        </div>}
        {u.status === 'failed' && <div className="transfer-ask"><span>{u.error}</span><button className="btn btn-xs" onClick={() => retryUpload(u.id)}>다시 시도</button></div>}
        {u.status === 'retrying' && <div className="transfer-ask"><span>{u.error}</span></div>}
      </li>)}
    </ul>}
  </div>
}

/** Files dropped anywhere but the file explorer would make the browser open
 *  them in place of the app; refuse the drop there and say where files go. */
function useDropGuard() {
  useEffect(() => {
    let hinted = 0
    const outside = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files') && !(event.target as Element | null)?.closest?.('[data-file-drop]')
    const over = (event: DragEvent) => {
      if (!outside(event)) return
      event.preventDefault()
      event.dataTransfer!.dropEffect = 'none'
      if (Date.now() - hinted > 8000) {
        hinted = Date.now()
        useToasts.getState().push('파일은 파일 탐색기의 폴더에 끌어다 놓으면 올라갑니다.', 'info')
      }
    }
    const drop = (event: DragEvent) => { if (outside(event)) event.preventDefault() }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => { window.removeEventListener('dragover', over); window.removeEventListener('drop', drop) }
  }, [])
}
