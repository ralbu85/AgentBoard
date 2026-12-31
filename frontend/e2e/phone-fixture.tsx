import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Slide} from '../src/components/Slide'
import {PhoneTabs} from '../src/components/Viewer/PhoneTabs'
import {useStore, type ViewerTab} from '../src/store'
import '../src/index.css'

// The phone's tab row and what slides over the page, with made-up tabs.
const session = (id: string, name: string) => ({id, cwd: '/p', host: 'local', status: 'running', sessionName: `t-${id}`, cmd: 'claude', process: 'claude', taskTitle: name})
useStore.setState({workspaceCwd: '/p', connection: 'online', sessions: {'1': session('1', '첫 번째 작업'), '2': session('2', '두 번째 작업')} as never})
const talk = (id: string): ViewerTab => ({id: `terminal:${id}`, path: `terminal:${id}`, name: id, type: 'terminal', content: '', lang: '', sessionId: id})
const file = (name: string): ViewerTab => ({id: `/p/${name}`, path: `/p/${name}`, name, type: 'code', content: '', lang: ''})

function Page() {
  const [tabs, setTabs] = useState([talk('1'), talk('2'), ...Array.from({length: 14}, (_, i) => file(`연구계획서_수정본_${i + 1}_최종.md`))])
  const [active, setActive] = useState('terminal:1'), [files, setFiles] = useState(false)
  return <div className="app"><div className="workbench" style={{paddingTop: 48}}><div className="viewer-inner compact-viewer">
    <PhoneTabs workspaceKey="p" tabs={tabs} activeId={active} onSelect={setActive} onClose={id => setTabs(all => all.filter(tab => tab.id !== id))} actions={null} />
    <button className="open-files-panel" onClick={() => setFiles(true)}>파일</button><output>{active}</output>
  </div></div>
  <Slide open={files} from="left" label="파일" onClose={() => setFiles(false)}><div style={{overflowY: 'auto'}}>{Array.from({length: 80}, (_, i) => <p key={i} style={{padding: 12}}>줄 {i}</p>)}</div></Slide></div>
}
createRoot(document.getElementById('root')!).render(<Page />)
// What a finger came to, in the trace of a test that failed.
for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) document.addEventListener(type, event => console.debug(type, (event.target as Element).className), true)
