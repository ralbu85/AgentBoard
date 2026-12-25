import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {useStore, type ViewerTab} from '../../store'
import {useInView} from '../Viewer/inView'
import {ExplorerColumn} from './ExplorerColumn'
import {OpenFiles} from './OpenFiles'

const KEY = JSON.stringify(['local', '/w'])
const file = (path: string, dirty = false): ViewerTab => ({id: path, path, name: path.split('/').pop()!, type: 'pdf', content: '', lang: '', dirty})
let root: Root, host: HTMLDivElement
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  const talk: ViewerTab = {id: 'terminal:1', path: 'terminal:1', name: 's1', type: 'terminal', content: '', lang: '', sessionId: '1'}
  useStore.setState({workspaceHost: 'local', workspaceCwd: '/w', activeId: null, sessions: {}, _restoredWorkspaces: {[KEY]: true},
    _viewerState: {[KEY]: {tabs: [talk, file('/w/a/보고서.pdf'), file('/w/b/보고서.pdf'), file('/w/c.pdf'), file('/w/d.pdf', true)], activeTabId: '/w/a/보고서.pdf'}}})
  useInView.setState({ids: ['/w/a/보고서.pdf', '/w/c.pdf']})
  act(() => root.render(createElement(OpenFiles, {onPick: vi.fn()})))
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); useInView.setState({ids: []}) })
const rows = () => [...host.querySelectorAll('.open-file')]
const press = async (label: string) => act(async () => { [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent)!.startsWith(label))!.click() })

it('lists the open files with their whole names, tells two of one name apart and marks what is in view', () => {
  expect(rows().map(row => row.querySelector('.open-file-name > span:last-child')!.textContent)).toEqual(['보고서.pdfa', '보고서.pdfb', 'c.pdf', 'd.pdf ●'])
  expect(rows().map(row => row.className.replace('open-file', '').trim())).toEqual(['active', '', 'in-view', ''])
})

it('closes what no pane shows, keeps unsaved work and sessions, and opens a closed one again', async () => {
  await press('안 보는 1개 닫기')
  const open = () => useStore.getState()._viewerState[KEY].tabs.map(tab => tab.id)
  expect(open()).toEqual(['terminal:1', '/w/a/보고서.pdf', '/w/c.pdf', '/w/d.pdf'])
  await press('c.pdf 닫기')
  await press('최근에 닫은 파일')
  expect([...host.querySelectorAll('.closed-files .open-file')].map(row => row.textContent!.replace(/^PDF/, ''))).toEqual(['c.pdf', '보고서.pdfb'])
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.closed-files .open-file-name')[1].click())
  expect(open()).toContain('/w/b/보고서.pdf')
  expect(host.querySelectorAll('.closed-files .open-file')).toHaveLength(1)
})

it('hides the whole column from its top, whatever is listed in it', async () => {
  const onClose = vi.fn()
  await act(async () => root.render(createElement(ExplorerColumn, {width: 280, onClose})))
  expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('파일 칸 숨기기')   // before the open files
  await press('파일 칸 숨기기')
  expect(onClose).toHaveBeenCalledOnce()
  act(() => useStore.setState({workspaceHost: 'office'}))   // another machine's files aren't shown, but it hides all the same
  expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('파일 칸 숨기기')
})
