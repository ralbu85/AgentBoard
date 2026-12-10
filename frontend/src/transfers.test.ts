import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {cancelUpload, PIECE, settleExisting, upload, useTransfers} from './transfers'

class FakeXHR {
  static sent: FakeXHR[] = []
  url = ''
  body: Blob | null = null
  status = 0
  responseText = ''
  withCredentials = false
  upload: {onprogress: ((e: {loaded: number}) => void) | null} = {onprogress: null}
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  open(_method: string, url: string) { this.url = url }
  send(body: Blob) { this.body = body; FakeXHR.sent.push(this) }
  abort() { this.onabort?.() }
  reply(status: number, data: object) { this.status = status; this.responseText = JSON.stringify(data); this.onload?.() }
  get query() { return new URLSearchParams(this.url.split('?')[1]) }
}
const request = (n: number) => vi.waitFor(() => { expect(FakeXHR.sent.length).toBe(n); return FakeXHR.sent[n - 1] })
const only = () => useTransfers.getState().uploads[0]

beforeEach(() => {
  FakeXHR.sent = []
  vi.stubGlobal('XMLHttpRequest', FakeXHR)
  vi.stubGlobal('fetch', vi.fn(async () => ({ok: true})))
  useTransfers.setState({uploads: [], landed: 0})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('sends a file in pieces and lands it where it was dropped', async () => {
  upload('/w/data', [new File([new Uint8Array(PIECE + 3)], 'big.bin')])
  const first = await request(1)
  expect(first.query.get('dir')).toBe('/w/data')
  expect(first.query.get('offset')).toBe('0')
  expect(first.query.get('size')).toBe(String(PIECE + 3))
  expect(first.body!.size).toBe(PIECE)
  first.upload.onprogress?.({loaded: PIECE / 2})
  expect(only().piece).toBe(PIECE / 2)
  first.reply(200, {ok: true, offset: PIECE})
  const second = await request(2)
  expect(second.query.get('offset')).toBe(String(PIECE))
  expect(second.body!.size).toBe(3)
  second.reply(200, {ok: true, path: '/w/data/big.bin', name: 'big.bin'})
  await vi.waitFor(() => expect(only().status).toBe('done'))
  expect(useTransfers.getState().landed).toBe(1)
})

it('waits out a dropped connection and continues where the server part ends', async () => {
  vi.useFakeTimers({toFake: ['setTimeout']})
  upload('/w', [new File(['0123456789'], 'a.txt')])
  ;(await request(1)).onerror?.()
  await vi.waitFor(() => expect(only().status).toBe('retrying'))
  await vi.advanceTimersByTimeAsync(1000)
  // The server kept five bytes of the piece that was cut off.
  ;(await request(2)).reply(409, {ok: false, offset: 5})
  const third = await request(3)
  expect(third.query.get('offset')).toBe('5')
  expect(third.body!.size).toBe(5)
  third.reply(200, {ok: true, path: '/w/a.txt', name: 'a.txt'})
  await vi.waitFor(() => expect(only().status).toBe('done'))
})

it('asks about a name that exists and keeps both when told to', async () => {
  upload('/w', [new File(['x'], 'a.txt')])
  ;(await request(1)).reply(409, {ok: false, exists: true})
  await vi.waitFor(() => expect(only().status).toBe('exists'))
  settleExisting(only().id, 'keep')
  const again = await request(2)
  expect(again.query.get('exists')).toBe('keep')
  again.reply(200, {ok: true, path: '/w/a (2).txt', name: 'a (2).txt'})
  await vi.waitFor(() => expect(only().name).toBe('a (2).txt'))
})

it('cancels the piece in flight and drops the server part', async () => {
  upload('/w', [new File(['x'.repeat(10)], 'a.txt'), new File(['y'], 'b.txt')])
  await request(1)
  cancelUpload(useTransfers.getState().uploads[0].id)
  expect(useTransfers.getState().uploads[0].status).toBe('canceled')
  expect(vi.mocked(fetch).mock.calls[0][0]).toContain('/api/upload?')
  expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({method: 'DELETE'})
  // The next file goes on.
  expect((await request(2)).query.get('name')).toBe('b.txt')
})
