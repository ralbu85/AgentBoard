import {Component, type ErrorInfo, type ReactNode} from 'react'
import {reloadApp} from '../appUpdate'

// An error while a view draws takes down everything above it up to the nearest
// boundary; with none, React empties the page and the reader sees only its grey.
// Each pane's tab has one, and the app has one around it all. What failed goes
// to the server's log once per page (`/api/client-error`), where it can be read
// without the reader's browser console.

const reported = new Set<string>()

function report(where: string, error: unknown, info: ErrorInfo) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  if (reported.has(message)) return
  reported.add(message)
  const stack = `${error instanceof Error ? error.stack || '' : ''}\n${info.componentStack || ''}`
  void fetch('/api/client-error', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, credentials: 'include', keepalive: true,
    body: JSON.stringify({where: where.slice(0, 64), message: message.slice(0, 2000), stack: stack.slice(0, 8000)}),
  }).catch(() => {})
}

export class ErrorBoundary extends Component<{where: string; children: ReactNode}, {error: unknown}> {
  state = {error: null as unknown}
  static getDerivedStateFromError(error: unknown) { return {error} }
  componentDidCatch(error: unknown, info: ErrorInfo) { report(this.props.where, error, info) }
  render() {
    const {error} = this.state
    if (!error) return this.props.children
    return <div className="viewer-empty file-note">
      <p>이 화면을 그리다 오류가 났습니다.</p>
      <code className="crash-message">{error instanceof Error ? error.message : String(error)}</code>
      <div className="crash-actions">
        <button className="btn" onClick={() => this.setState({error: null})}>다시 그리기</button>
        <button className="btn" onClick={() => void reloadApp()}>새로고침</button>
      </div>
    </div>
  }
}
