import {expect, it} from 'vitest'
import {progressLine} from './sessionProgress'
import type {Session} from './types'

const session = (process: string, status = 'running') => ({id: '1', process, cmd: 'claude', status} as Session)

it('says the same for every agent: what it waits for, what it said last, what it is on, what was asked', () => {
  const turn = {request: '배포해줘', said: '배포하겠습니다.', doing: './deploy.sh'}
  for (const process of ['claude', 'agy', 'codex', 'node']) {
    expect(progressLine(session(process), 'working', turn)).toBe('배포하겠습니다.')
    expect(progressLine(session(process), 'waiting', turn)).toBe('./deploy.sh')
    expect(progressLine(session(process), 'waiting', {...turn, doing: ''})).toBe('배포하겠습니다.')
    expect(progressLine(session(process), 'working', {...turn, said: ''})).toBe('./deploy.sh')
    expect(progressLine(session(process), 'idle', {request: '배포해줘'})).toBe('요청: 배포해줘')
  }
})

it('has a line for a new agent and for a terminal too', () => {
  expect(progressLine(session('agy'), 'idle', {request: '', said: '', doing: ''})).toBe('아직 요청이 없습니다')
  expect(progressLine(session('codex'), 'idle', {})).toBe('')   // its conversation wasn't found: nothing is claimed
  expect(progressLine(session('bash'), 'idle')).toBe('명령을 기다립니다')
  expect(progressLine(session('python'), 'idle')).toBe('python 실행 중')
  expect(progressLine(session(''), 'running')).toBe('')
  expect(progressLine(session('bash', 'stopped'), 'stopped')).toBe('')
})
