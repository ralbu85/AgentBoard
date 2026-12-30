import {afterEach, expect, it, vi} from 'vitest'
import {extOf, langOf, openPath} from './openFile'
import {useStore} from '../../store'
import {readAhead, signatureOf} from '../../fileReads'

const realOpen = useStore.getState().openTab
afterEach(() => { vi.unstubAllGlobals(); useStore.setState({openTab: realOpen, _viewerState: {}}) })

it('gives every common source its editor language', () => {
  expect(['a.py', 'b.tsx', 'c.jsx', 'd.R', 'e.sh', 'f.toml', 'g.ini', 'Dockerfile', 'Makefile', 'h.jl', 'i.m', 'j.mo', 'k.f90', 'l.yaml', 'm.Rmd', 'n.html', 'CMakeLists.txt', '.bashrc'].map(langOf))
    .toEqual(['python', 'tsx', 'jsx', 'r', 'shell', 'toml', 'properties', 'dockerfile', 'shell', 'julia', 'octave', 'modelica', 'fortran', 'yaml', 'markdown', 'html', 'cmake', 'shell'])
  expect(langOf('notes.txt')).toBe('')
  expect(extOf('.gitignore')).toBe('')
  expect(extOf('archive.tar.gz')).toBe('gz')
})

function opened() {
  const spy = vi.fn<typeof realOpen>()
  useStore.setState({openTab: spy})
  return spy
}

it('opens what isn\'t text as a file tab, without reading it', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const open = opened()
  for (const name of ['run.mp4', 'talk.mp3', 'fuel.xlsx', 'memo.docx', 'model.pkl', 'old.hwp']) await openPath(`/w/${name}`, 'k')
  await openPath('/w/huge.log', 'k', 50 * 1024 * 1024)
  expect(fetch).not.toHaveBeenCalled()
  expect(open.mock.calls.map(c => c[0].type)).toEqual(Array(7).fill('file'))
  expect(open.mock.calls[0][0].content).toBe('/api/file-raw?path=%2Fw%2Frun.mp4')
})

const tabs = () => useStore.getState()._viewerState.k?.tabs || []
const answers = (replies: Record<string, object | null>) => vi.fn(async (url: string) => {
  const reply = replies[decodeURIComponent(url.split('path=')[1])]
  return new Response(JSON.stringify(reply || {error: 'Not a file'}), {status: reply ? 200 : 404})
})

it('reads text in its own encoding, and a binary file found by its bytes becomes a file tab', async () => {
  vi.stubGlobal('fetch', answers({
    '/w/fuel.csv': {content: '선박,연료\n', version: 'v1', encoding: 'cp949'},
    '/w/blob': {content: '', binary: true, version: 'v2'},
    '/w/paper.tex': {content: '\\section{A}', version: 'v3', encoding: 'utf-8'},
  }))
  for (const path of ['/w/fuel.csv', '/w/blob', '/w/paper.tex']) expect(await openPath(path, 'k')).toBe(true)
  const [csv, blob, tex] = tabs()
  expect([csv.type, csv.encoding, csv.version, csv.disk]).toEqual(['code', 'cp949', 'v1', '선박,연료\n'])
  expect([blob.type, blob.content]).toEqual(['file', '/api/file-raw?path=%2Fw%2Fblob'])
  expect([tex.type, tex.lang, tex.encoding]).toEqual(['latex', 'latex', undefined])
})

it('shows a file\'s tab at once, reads it once, and doesn\'t read one that is open', async () => {
  let arrive = () => {}
  const fetch = vi.fn((_url: string) => new Promise(resolve => { arrive = () => resolve(new Response(JSON.stringify({content: '# 제목', version: 'v1', signature: 's1'}))) }))
  vi.stubGlobal('fetch', fetch)
  readAhead('/w/a.md')   // the pointer came to rest on its name
  const opened = openPath('/w/a.md', 'k'), again = openPath('/w/a.md', 'k')
  expect(tabs().map(t => [t.path, t.type, t.pending])).toEqual([['/w/a.md', 'markdown', true]])
  arrive()
  expect(await Promise.all([opened, again])).toEqual([true, true])
  expect(tabs().map(t => [t.content, t.pending])).toEqual([['# 제목', false]])
  expect(await openPath('/w/a.md', 'k')).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect([signatureOf('/w/a.md', 'v1'), signatureOf('/w/a.md', 'v0')]).toEqual(['s1', ''])
})

it('goes back to what was in view when a file can\'t be read', async () => {
  vi.stubGlobal('fetch', answers({'/w/a.md': {content: 'a', version: 'v1'}}))
  await openPath('/w/a.md', 'k')
  expect(await openPath('/w/gone.md', 'k')).toBe(false)
  expect([tabs().map(t => t.path), useStore.getState()._viewerState.k.activeTabId]).toEqual([['/w/a.md'], '/w/a.md'])
})
