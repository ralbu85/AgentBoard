import {beforeEach, expect, it, vi} from 'vitest'
import {useStore} from '../../store'
import {registerDocument} from '../../documentFlush'
import type {Session} from '../../types'
import {requestsIn} from '../Viewer/changeMarks'
import {noteKeys, noteMessage} from './agentRequests'

const W = '["local","/w"]'
beforeEach(() => useStore.setState({sessions: {s1: {id: 's1', cwd: '/w'} as Session}}))

it('counts a message, and Enter after typed text, as a request in the session\'s workspace', () => {
  const start = requestsIn(W)
  noteMessage('s1')
  expect(requestsIn(W)).toBe(start + 1)
  for (const key of ['읽', '어줘', '\r']) noteKeys('s1', key)
  expect(requestsIn(W)).toBe(start + 2)
  // Pasted lines, then Enter: one request.
  for (const key of ['첫 줄\r둘째 줄', '\r']) noteKeys('s1', key)
  expect(requestsIn(W)).toBe(start + 3)
  noteMessage('gone')
  expect(requestsIn(W)).toBe(start + 3)
})

it('saves a document waiting to be saved, for the agent to read', () => {
  const flush = vi.fn(async () => ({ok: true}))
  const drop = registerDocument('doc', {dirty: () => true, flush})
  for (const key of ['읽어줘', '\r']) noteKeys('s1', key)
  expect(flush).toHaveBeenCalledOnce()
  drop()
})

it('leaves out a lone Enter, a menu\'s digit, a one-key answer, Alt+Enter and keys erased', () => {
  const start = requestsIn(W)
  for (const keys of [['\r'], ['1'], ['y', '\r'], ['ab', '\x1b\r'], ['\x1b[A', '\x1b[B', '\r'], ['ab', '\x7f', '\r'], ['ab', '\x15', '\r']]) {
    noteKeys('s1', '\x03')
    keys.forEach(key => noteKeys('s1', key))
  }
  expect(requestsIn(W)).toBe(start)
})
