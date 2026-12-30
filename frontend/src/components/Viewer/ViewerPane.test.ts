import {act, createElement, useContext} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {EditorView} from '@codemirror/view'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {useStore, type ViewerTab} from '../../store'
import {moveTab, newLeaf, saveLayout} from './layout'
import {OpenNamed} from './openFile'
import {showBeside, useInView} from './inView'
import {ViewerPane} from './ViewerPane'

let name = '/w/b.py', line = 0
vi.mock('../Terminal/InputCard', () => ({InputCard: () => null}))
vi.mock('../Terminal/TerminalPane', () => ({TerminalPane: ({sessionId}: {sessionId: string}) => {
  const open = useContext(OpenNamed)
  return createElement('a', {className: 'talk', onClick: () => open(sessionId, name, line)}, `conversation ${sessionId}`)
}}))

const KEY = JSON.stringify(['local', '/w'])
const talk = (id: string): ViewerTab => ({id: `terminal:${id}`, path: `terminal:${id}`, name: `s${id}`, type: 'terminal', content: '', lang: '', sessionId: id})
const file = (path: string): ViewerTab => ({id: path, path, name: path.slice(3), type: 'code', content: 'x\ny\nz\n', lang: 'python', version: 'v', disk: 'x\ny\nz\n'})
let root: Root, host: HTMLDivElement
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); name = '/w/b.py'; line = 0
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener() {}, removeEventListener() {}}))
  vi.stubGlobal('ResizeObserver', class {observe() {} unobserve(){} disconnect() {}})
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList   // CodeMirror measures its text; jsdom has none
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).startsWith('/api/file?')
    ? new Response(JSON.stringify({content: 'x\ny\nz\n', version: 'v', encoding: 'utf-8'})) : new Response('{}', {status: 404})))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete (Range.prototype as {getClientRects?: unknown}).getClientRects })

const draw = async (tabs: ViewerTab[], active: string) => {
  const session = (id: string) => ({id, cwd: '/w', host: 'local', status: 'running', sessionName: `t${id}`})
  useStore.setState({workspaceHost: 'local', workspaceCwd: '/w', activeId: '1', hiddenSessions: [], sessions: {'1': session('1'), '2': session('2')} as never,
    _restoredWorkspaces: {[KEY]: true}, _viewerState: {[KEY]: {tabs, activeTabId: active}}})
  await act(async () => root.render(createElement(ViewerPane)))
}
const click = async (id: string) => { await act(async () => { [...host.querySelectorAll<HTMLElement>('.talk')].find(a => a.textContent!.endsWith(id))!.click() }); await act(async () => { await new Promise(done => setTimeout(done, 20)) }) }

it('opens a file named in a conversation beside it, and leaves the conversation in view', async () => {
  const one = newLeaf(['terminal:1', 'terminal:2', '/w/a.py'], 'terminal:1')
  saveLayout(KEY, moveTab(one, '/w/a.py', one.id, 'right'))
  await draw([talk('1'), talk('2'), file('/w/a.py')], 'terminal:1')
  line = 2
  await click('1')
  const [left, right] = [...host.querySelectorAll('.leaf-pane')]
  expect(left.querySelector('.talk')?.textContent).toBe('conversation 1')
  expect(right.textContent).toContain('b.py')
  expect(useStore.getState()._viewerState[KEY].activeTabId).toBe('/w/b.py')
  // At the line it was named with, now and for another line while it is open.
  const at = () => { const {state} = EditorView.findFromDOM(right.querySelector<HTMLElement>('.cm-editor')!)!; return state.doc.lineAt(state.selection.main.head).number }
  expect(at()).toBe(2)
  line = 3
  await click('1')
  expect(at()).toBe(3)
})

it('opens it as a tab of the same pane when nothing beside shows files, never over another conversation', async () => {
  const one = newLeaf(['terminal:1', 'terminal:2'], 'terminal:1')
  saveLayout(KEY, moveTab(one, 'terminal:2', one.id, 'right'))
  await draw([talk('1'), talk('2')], 'terminal:2')
  await click('1')
  const [left, right] = [...host.querySelectorAll('.leaf-pane')]
  expect([left.querySelector('.talk'), left.textContent?.includes('b.py')]).toEqual([null, true])
  expect(right.querySelector('.talk')?.textContent).toBe('conversation 2')
})

it('shows a file from the list next to the one being read: in a new half, then in the half that shows a file', async () => {
  const shown = () => [...host.querySelectorAll('.leaf-pane')].map(pane => pane.querySelector('[aria-selected=true]')?.getAttribute('data-tab-id'))
  await draw([file('/w/a.py'), file('/w/b.py'), file('/w/c.py')], '/w/a.py')
  await act(async () => showBeside('/w/b.py'))
  expect(shown()).toEqual(['/w/a.py', '/w/b.py'])
  expect(useInView.getState().ids).toEqual(['/w/b.py', '/w/a.py'])
  await act(async () => useStore.getState().setActiveTab('/w/a.py'))
  await act(async () => showBeside('/w/c.py'))
  expect(shown()).toEqual(['/w/a.py', '/w/c.py'])
})

it('keeps a Markdown page behind the terminal following its file, so coming back shows the agent\'s text at once', async () => {
  let disk = {content: 'Old.\n\n![](fig.png)\n', version: 'v'}
  const asked: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { asked.push(String(url)); return new Response(JSON.stringify(
    String(url).startsWith('/api/file-stat') ? {signature: disk.version} : String(url).startsWith('/api/file?') ? {...disk, encoding: 'utf-8'} : {notes: []})) }))
  const page: ViewerTab = {...file('/w/a.md'), type: 'markdown', lang: 'markdown', content: disk.content, disk: disk.content}
  await draw([talk('1'), page], '/w/a.md')
  const picture = host.querySelector('.md-rendered img')
  const pick = (id: string) => act(async () => { useStore.setState(s => ({_viewerState: {[KEY]: {...s._viewerState[KEY], activeTabId: id}}})) })
  await pick('terminal:1')
  expect(host.querySelector('.talk')).not.toBeNull()
  expect(host.querySelector<HTMLElement>('.viewer-kept')!.hidden).toBe(true)
  disk = {content: 'Agent.\n\n![](fig.png)\n', version: 'w'}
  await vi.waitFor(() => expect(host.querySelector('.md-rendered')?.textContent).toContain('Agent.'), {timeout: 6000})
  await pick('/w/a.md')
  expect(host.querySelector<HTMLElement>('.viewer-kept')!.hidden).toBe(false)
  expect(host.querySelector('.md-rendered img')).toBe(picture)   // not fetched again
  expect(asked.some(url => url.includes('/api/file-raw'))).toBe(false)
}, 10000)
