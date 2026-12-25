import {createRoot} from 'react-dom/client'
import {ViewerPane} from '../src/components/Viewer/ViewerPane'
import {useStore, type ViewerTab} from '../src/store'
import '../src/index.css'

// Two PDFs in one pane, and a list beside it as the open files are.
const KEY = JSON.stringify(['local', '/w'])
const tab = (name: string): ViewerTab => ({id: `/w/${name}`, path: `/w/${name}`, name, type: 'pdf', content: `/api/file-raw?path=/w/${name}`, lang: ''})
const tabs = [tab('a.pdf'), tab('b.pdf')]
useStore.setState({workspaceHost: 'local', workspaceCwd: '/w', activeId: null, sessions: {}, hiddenSessions: [],
  _restoredWorkspaces: {[KEY]: true}, _viewerState: {[KEY]: {tabs, activeTabId: tabs[0].id}}})
createRoot(document.getElementById('root')!).render(<div style={{display: 'flex', height: '100vh'}}>
  <div style={{width: 160}}><input id="talk" style={{width: 100}} />{tabs.map(t => <button key={t.id} className="listed" onClick={() => useStore.getState().setActiveTab(t.id)}>{t.name}</button>)}</div>
  <div style={{flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column'}}><ViewerPane /></div>
</div>)
