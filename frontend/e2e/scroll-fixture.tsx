import {createRoot} from 'react-dom/client'
import {InputCard} from '../src/components/Terminal/InputCard'
import {TerminalPane} from '../src/components/Terminal/TerminalPane'
import {writeSnapshot} from '../src/components/Terminal/TerminalManager'
import {useStore} from '../src/store'
import '../src/index.css'

// A pane with an agent's session, as the app lays it out. Synthetic: no login,
// backend or process; the test answers the conversation's requests.
const id = 'fixture'
useStore.setState({activeId: id, sessions: {[id]: {id, cwd: '/fixture', host: 'local', sessionName: 'fixture', cmd: 'claude', status: 'running', process: 'claude', createdAt: 1, memKB: 0, aiState: 'idle'}}})
document.body.style.cssText = 'margin:0;height:100dvh;overflow:hidden'
const root = document.getElementById('root')!
root.style.cssText = 'height:100dvh'
createRoot(root).render(<div className="leaf-pane" style={{display: 'flex', height: '100%'}}><div className="pane-sheet">
  <div className="viewer-content terminal-tab-content" style={{flex: 1}}><TerminalPane sessionId={id}/><InputCard sessionId={id}/></div>
</div></div>)
const rows = (n: number) => Array.from({length: n + 40}, (_, i) => `row ${i} 한글과 English`).join('\r\n') + '\r\x1b[?25l'
;(window as any).fixture = {output: (n: number) => writeSnapshot(id, rows(n), 100, 40, true, 1, false)}
