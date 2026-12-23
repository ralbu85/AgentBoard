import { reloadApp, useAppUpdate } from '../appUpdate'
import { useToasts } from '../toasts'
import { Transfers } from './Transfers'

export function Toaster() {
  const toasts = useToasts((s) => s.toasts)
  const dismiss = useToasts((s) => s.dismiss)
  const outdated = useAppUpdate((s) => s.outdated)
  // Always mounted: uploads keep their guard (leaving the page, stray drops) with nothing to show.
  return (
    <div className="toaster">
      <Transfers />
      {outdated && (
        <div className="toast toast-info app-update" role="status">
          <span>AgentBoard가 새 버전으로 바뀌었습니다. 이 화면은 이전 버전입니다.</span>
          <button onClick={() => void reloadApp()}>새로고침</button>
        </div>
      )}
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.type}${t.action ? ' with-action' : ''}`} onClick={() => dismiss(t.id)}>
          {t.action ? <><span>{t.message}</span><button onClick={t.action.run}>{t.action.label}</button></> : t.message}
        </div>
      ))}
    </div>
  )
}
