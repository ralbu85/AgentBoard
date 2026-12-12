import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {useDocumentFile, type DocumentFile} from './documentFile'
import {documentDirty, flushDocument} from '../../documentFlush'
import type {ViewerTab} from '../../store'

const TAB: ViewerTab = {id: 'd', name: 'fuel.xlsx', path: '/w/fuel.xlsx', content: '/api/file-raw?path=%2Fw%2Ffuel.xlsx', type: 'file', lang: ''}
let root: Root, host: HTMLDivElement, doc: DocumentFile
let disk: {signature: string; reads: number}, writes: {expected: string; backup: boolean; body: Uint8Array}[], reply: (n: number) => {status: number; body: object}

let shownBefore: (number | undefined)[]   // the version on screen each time a read was about to replace it
function Probe({source}: {source?: string}) {
  doc = useDocumentFile(TAB, {writable: true, idle: 20, source, beforeReplace: () => shownBefore.push(doc?.file?.bytes[0])})
  return null
}
const wait = (ms: number) => act(() => new Promise(resolve => setTimeout(resolve, ms)))

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  disk = {signature: 's1', reads: 0}
  writes = []
  shownBefore = []
  reply = () => ({status: 200, body: {ok: true, signature: `w${writes.length}`, backup: writes.length === 1 ? '/kept/fuel.xlsx' : null}})
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url, 'http://x')
    if (u.pathname === '/api/file-raw') {
      disk.reads++
      return {ok: true, headers: new Headers({'X-File-Signature': disk.signature}), arrayBuffer: async () => new Uint8Array([disk.reads]).buffer}
    }
    if (u.pathname === '/api/file-stat') return {ok: true, json: async () => ({signature: disk.signature})}
    if (u.pathname === '/api/file-bytes') {
      writes.push({expected: u.searchParams.get('expected')!, backup: u.searchParams.has('backup'), body: init!.body as Uint8Array})
      const {status, body} = reply(writes.length)
      if (status === 200) disk.signature = (body as {signature: string}).signature
      return {ok: status === 200, status, json: async () => body}
    }
    throw new Error(url)
  }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

async function open(source?: string) {
  act(() => root.render(createElement(Probe, {source})))
  await wait(10)
  let n = 0
  doc.setExport({bytes: async () => new Uint8Array([9, ++n])})
}

it('writes the editor\'s export over the version it read, a moment after an edit, keeping the original once', async () => {
  await open()
  expect(doc.file?.bytes).toEqual(new Uint8Array([1]))
  expect(flushDocument(TAB.id)).toBeNull()   // nothing unsaved: a closing tab doesn't write
  act(() => doc.edited())
  expect(doc.state).toBe('pending')
  expect(documentDirty(TAB.id)).toBe(true)
  await wait(60)
  expect(writes).toEqual([{expected: 's1', backup: true, body: new Uint8Array([9, 1])}])
  expect(doc.state).toBe('saved')
  expect(doc.backup).toBe('/kept/fuel.xlsx')
  // The next write names the version this tab wrote, and keeps no second copy.
  act(() => doc.edited())
  expect((await act(() => flushDocument(TAB.id)!))).toEqual({ok: true})
  expect(writes[1]).toMatchObject({expected: 'w1', backup: false})
  expect(documentDirty(TAB.id)).toBe(false)
})

it('stops at a file changed outside, and writes over it only when asked', async () => {
  await open()
  reply = n => n === 1 ? {status: 409, body: {ok: false, error: '파일이 바깥에서 바뀌었습니다.', signature: 's2'}} : {status: 200, body: {ok: true, signature: 'w2', backup: null}}
  act(() => doc.edited())
  await wait(60)
  expect(doc.outside).toBe(true)
  expect(doc.state).toBe('conflict')
  // More edits don't retry against the file that moved on.
  act(() => doc.edited())
  await wait(60)
  expect(writes).toHaveLength(1)
  disk.signature = 's2'
  expect(await act(() => doc.keepMine())).toEqual({ok: true})
  expect(writes[1].expected).toBe('s2')
  expect(doc.outside).toBe(false)
})

it('loads a version written outside by itself, unless the tab has unsaved work', async () => {
  await open()
  disk.signature = 's9'   // an agent rewrote the file
  await wait(2300)        // it holds still for a tick of the 1 s poll
  expect(doc.file?.key).toBe(2)
  expect(doc.file?.bytes).toEqual(new Uint8Array([2]))
  // The editor heard of it while it still showed the old version, so it could note where the reader was.
  expect(shownBefore).toEqual([undefined, 1])
  doc.setExport({bytes: async () => new Uint8Array([7])})
  act(() => doc.edited())
  disk.signature = 's10'
  reply = () => ({status: 409, body: {ok: false}})
  await wait(2300)
  expect(doc.outside).toBe(true)
  expect(doc.file?.key).toBe(2)
  act(() => doc.reread())
  await wait(20)
  expect(doc.file?.key).toBe(3)
  expect(doc.outside).toBe(false)
  expect(doc.state).toBe('saved')
}, 10_000)
