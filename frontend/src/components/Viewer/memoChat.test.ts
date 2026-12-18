import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {expect, it, vi} from 'vitest'
import {useStore} from '../../store'
import {useDrafts} from '../Terminal/drafts'
import {MemoChatButton} from './memoChat'

it('puts the memos into the session input and takes them off the list, so the next request carries only new ones', () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  useStore.setState({sessions: {'3': {id: '3', cwd: '/p', cmd: 'claude', status: 'running'} as any}, activeId: '3'})
  const draft = () => useDrafts.getState().drafts[JSON.stringify(['local', '3', '/p'])]
  // The file's list, as its owner keeps it: what was put is cleared.
  let memos = ['표를 줄여 주세요']
  const onPut = vi.fn(() => { memos = [] })
  const host = document.createElement('div'), root = createRoot(host)
  const draw = () => act(() => root.render(createElement(MemoChatButton, {ownerKey: JSON.stringify(['local', '/p']), count: memos.length, compose: () => memos.join('\n'), onPut})))
  const button = () => host.querySelector<HTMLButtonElement>('.vtab-send')!

  draw()
  act(() => button().click())
  expect(draft()).toBe('표를 줄여 주세요')
  expect(onPut).toHaveBeenCalledTimes(1)

  // Nothing left to put: the button does nothing until there is a new memo.
  draw()
  expect(button().disabled).toBe(true)
  memos = ['서론을 다시 써 주세요']
  draw()
  act(() => button().click())
  expect(draft()).toBe('표를 줄여 주세요\n\n서론을 다시 써 주세요')
  expect(onPut).toHaveBeenCalledTimes(2)

  // With no session of this workspace to take them, the memos stay.
  useStore.setState({sessions: {}})
  memos = ['남는 메모']
  draw()
  act(() => button().click())
  expect(onPut).toHaveBeenCalledTimes(2)
  act(() => root.unmount())
})
