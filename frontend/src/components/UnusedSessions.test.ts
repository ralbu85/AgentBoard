import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {api} from '../api'
import {useStore} from '../store'
import {useToasts} from '../toasts'
import type {Session} from '../types'
import {SessionManager} from './SessionManager'
import {ago} from './UnusedSessions'

const session = (id: string, cwd: string): Session => ({id, aiState: 'idle', cwd, host: 'local', sessionName: 'term-' + id, cmd: 'claude', status: 'running', process: 'claude', createdAt: 1, memKB: 0, autoTitle: '일 ' + id} as Session)
const now = Date.now() / 1000, use = (days: number, asks: string[] = [], job = '') => ({usedAt: now - days * 86400 - 60, asks, job})
let root: Root, host: HTMLDivElement, asked: string[], agree: boolean
beforeEach(async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); asked = []; agree = true
  vi.stubGlobal('confirm', (text: string) => { asked.push(text); return agree })
  vi.spyOn(api, 'attachAll').mockResolvedValue({attached: [], live: 6})
  vi.spyOn(api, 'ended').mockResolvedValue({sessions: []})
  vi.spyOn(api, 'sessionUse').mockResolvedValue({sessions: {
    '1': use(9), '2': use(20), '3': use(40, ['terminal']), '4': use(10, ['job'], 'python train.py'), '5': use(1), '6': use(100)}})
  useToasts.setState({toasts: []})
  useStore.setState({connection: 'online', progress:{}, hiddenSessions: [], unreadCompletions: [], activeId: null, _viewerState: {},
    sessions: Object.fromEntries(['1', '2', '3', '4', '5', '6'].map(id => [id, session(id, +id % 2 ? '/w/odd' : '/w/even')]))})
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(SessionManager, {onClose: () => {}})))
  await click(button('오래 안 쓴 세션'))
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent!.startsWith(label))!
const click = (element: HTMLElement) => act(async () => { element.click(); await new Promise(done => setTimeout(done, 0)) })
const rows = () => [...host.querySelectorAll('.unused-row')].map(row => `${row.querySelector('input')!.checked ? '✓' : ' '}${row.querySelector('.unused-name > span')!.textContent}`)
const box = (name: string) => [...host.querySelectorAll('.unused-row')].find(row => row.textContent!.includes(name))!.querySelector('input')!
const toast = () => useToasts.getState().toasts.slice(-1)[0]?.message

it('lists what was not used by workspace, oldest first, and picks only what opens again', async () => {
  expect(button('오래 안 쓴 세션').textContent).toBe('오래 안 쓴 세션 5')
  expect(rows()).toEqual(['✓일 6', '✓일 2', ' 일 4', ' 일 3', '✓일 1'])
  expect(host.querySelector('.session-manager')!.textContent).toContain('뒤에서 실행 중: python train.py')
  await click(button('2주'))
  expect(rows()).toEqual(['✓일 6', '✓일 2', ' 일 3'])
})

it('ends the picked ones on one question, and leaves one that is in use again', async () => {
  const kill = vi.spyOn(api, 'kill').mockImplementation(async id => id === '2' ? {asks: ['working'], job: ''} : {ok: true, ended: {id: 'e' + id}})
  agree = false
  await click(button('고른 3개 종료'))
  expect([asked.length, kill.mock.calls.length]).toEqual([1, 0])
  agree = true
  await click(button('고른 3개 종료'))
  expect(kill.mock.calls).toEqual([['6', false], ['2', false], ['1', false]])
  expect(Object.keys(useStore.getState().sessions)).toEqual(['2', '3', '4', '5'])
  expect(toast()).toBe('세션 2개를 종료했습니다. 1개는 그사이 다시 쓰기 시작해 그대로 두었습니다.')
})

it('says what one picked by hand would lose, and ends it only for that', async () => {
  const kill = vi.spyOn(api, 'kill').mockImplementation(async (id, sure) => sure ? {ok: true} : {asks: id === '3' ? ['terminal'] : ['job'], job: id === '3' ? '' : 'python other.py'})
  await click(host.querySelector<HTMLInputElement>('[aria-label="/w/even 모두 고르기"]')!)   // all of them
  await click(host.querySelector<HTMLInputElement>('[aria-label="/w/even 모두 고르기"]')!)   // none of them
  await click(box('일 1')); await click(box('일 3')); await click(box('일 4'))
  await click(button('고른 2개 종료'))
  expect(asked[0]).toContain('잃는 것이 있는 세션 2개'); expect(asked[0]).toContain('python train.py'); expect(asked[0]).not.toContain('이어서 열 수')
  // The command that runs now is another one than the reader agreed to stop.
  expect(kill.mock.calls).toEqual([['3', false], ['3', true], ['4', false]])
})

it('stops at the first that cannot be ended', async () => {
  const kill = vi.spyOn(api, 'kill').mockResolvedValueOnce({ok: true}).mockResolvedValue({ok: false})
  await click(button('고른 3개 종료'))
  expect([kill.mock.calls.length, toast()]).toEqual([2, '세션 1개를 종료했습니다. 2개는 종료하지 못했습니다.'])
})

it('says how long ago in the unit one thinks in', () => {
  expect([0.5, 9, 20, 95].map(days => ago(1e9 - days * 86400, 1e9))).toEqual(['오늘', '9일 전', '2주 전', '3달 전'])
})
