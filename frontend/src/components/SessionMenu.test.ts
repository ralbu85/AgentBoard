import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {api} from '../api'
import {completionKey, useStore} from '../store'
import {useToasts} from '../toasts'
import type {Session} from '../types'
import * as ws from '../ws'
import {FolderList} from './Sidebar/FolderList'
import {SessionManager} from './SessionManager'
import {SessionMenu} from './SessionMenu'
import {Toaster} from './Toaster'

const session = (id: string): Session => ({id, aiState: 'idle', cwd: '/w', host: 'local', sessionName: 'term-' + id, cmd: 'claude', status: 'running', process: 'claude', createdAt: 1, memKB: 0, autoTitle: '일 ' + id} as Session)
let root: Root, host: HTMLDivElement, asked: string[], agree: boolean
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); asked = []; agree = true
  vi.stubGlobal('confirm', (text: string) => { asked.push(text); return agree })
  vi.spyOn(api, 'changeSessionView').mockResolvedValue({ok: false})
  vi.spyOn(api, 'attachAll').mockResolvedValue({attached: [], live: 2})
  useToasts.setState({toasts: []})
  useStore.setState({connection: 'online', sessions: {'1': session('1'), '2': session('2')}, titles: {}, hiddenSessions: [], hiddenWorkspaces: [], workspaceFolders: [], workspaceOrder: [], unreadCompletions: [], activeId: null, _viewerState: {}})
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const draw = (...more: Parameters<typeof createElement>[]) => act(async () => root.render(createElement('div', null, createElement(Toaster), createElement(SessionMenu), createElement(FolderList), ...more.map(m => createElement(...m)))))
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); await new Promise(done => setTimeout(done, 0)) })
const open = (name: string) => click(host.querySelector(`[aria-label="${name} 세션 메뉴"]`))
const item = (label: string) => [...document.querySelectorAll('.session-menu-item, .session-manager button, .toast button')].find(b => b.textContent!.startsWith(label))
const names = () => [...host.querySelectorAll('.workspace-session-name')].map(n => n.textContent)

it('ends a session at rest without a question, and its notice opens it again', async () => {
  const kill = vi.spyOn(api, 'kill').mockResolvedValue({ok: true, ended: {id: 'e1', title: '일 1'}})
  const reopen = vi.spyOn(api, 'reopen').mockResolvedValue({ok: true, id: '7'})
  vi.spyOn(api, 'workers').mockResolvedValue([session('2'), session('7')])
  await draw()
  await open('일 1')
  await click(item('종료'))
  expect([asked, kill.mock.calls, names()]).toEqual([[], [['1', false]], ['일 2']])
  expect(document.querySelector('.session-menu')).toBeNull()
  await click(item('이어서 열기'))
  expect(reopen).toHaveBeenCalledWith('e1')
  expect([useStore.getState().activeId, names()]).toEqual(['7', ['일 2', '일 7']])
})

it('asks first when the server says something would be lost, and leaves the session on a no', async () => {
  const kill = vi.spyOn(api, 'kill').mockImplementation(async (_id, sure) => sure ? {ok: true, ended: null} : {asks: ['working', 'terminal']})
  await draw()
  agree = false
  await open('일 1'); await click(item('종료'))
  expect(asked[0]).toContain('작업 중입니다'); expect(asked[0]).toContain('일반 터미널')
  expect([kill.mock.calls.length, names()]).toEqual([1, ['일 1', '일 2']])
  agree = true
  await open('일 1'); await click(item('종료'))
  expect([kill.mock.lastCall, names()]).toEqual([['1', true], ['일 2']])
  expect(item('이어서 열기')).toBeUndefined()   // a plain terminal has nothing to open again
})

it('renames a session, and an empty name gives the automatic one back', async () => {
  const send = vi.spyOn(ws, 'send').mockImplementation(() => {})
  await draw()
  for (const name of ['표 고치기 ', '']) {
    await open('일 1'); await click(item('이름 바꾸기'))
    const input = document.querySelector<HTMLInputElement>('.session-menu-name input')!
    expect(document.activeElement).toBe(input)
    input.value = name
    await click(document.querySelector('.session-menu-name button'))
  }
  expect(send.mock.calls.map(([m]) => m)).toEqual([{type: 'title', id: '1', title: '표 고치기'}, {type: 'title', id: '1', title: ''}])
})

it('hides one and shows it again from the manager, which also lists the ended ones', async () => {
  vi.spyOn(api, 'ended').mockResolvedValue({sessions: [{id: 'e1', title: '지난 일', cwd: '/w', agent: 'codex', endedAt: 1}]})
  const reopen = vi.spyOn(api, 'reopen').mockResolvedValue({ok: false, detail: '대화 기록 파일이 지워져 이어서 열 수 없습니다.'})
  await draw([SessionManager as never, {onClose: () => {}} as never])
  await act(async () => { host.querySelector('.workspace-session-row')!.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: 5, clientY: 5})) })
  await click(item('숨기기'))
  expect([names(), useStore.getState().hiddenSessions]).toEqual([['일 2'], [completionKey(session('1'))]])
  await click(item('숨긴 세션 1'))
  await click(item('다시 보이기'))
  expect(names()).toEqual(['일 1', '일 2'])
  await click(item('종료함 1'))
  expect(host.querySelector('.session-manager-list')!.textContent).toContain('지난 일')
  await click(item('이어서 열기'))
  expect(reopen).toHaveBeenCalledWith('e1')
  expect(host.querySelector('.toaster')!.textContent).toContain('대화 기록 파일이 지워져')
})
