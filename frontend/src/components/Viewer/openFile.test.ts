import {afterEach, expect, it, vi} from 'vitest'
import {extOf, langOf, openPath} from './openFile'
import {useStore} from '../../store'

const realOpen = useStore.getState().openTab
afterEach(() => { vi.unstubAllGlobals(); useStore.setState({openTab: realOpen}) })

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

it('reads text in its own encoding, and a binary file found by its bytes becomes a file tab', async () => {
  const replies: Record<string, object> = {
    '/w/fuel.csv': {content: '선박,연료\n', version: 'v1', encoding: 'cp949'},
    '/w/blob': {content: '', binary: true, version: 'v2'},
    '/w/paper.tex': {content: '\\section{A}', version: 'v3', encoding: 'utf-8'},
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const path = decodeURIComponent(url.split('path=')[1])
    return new Response(JSON.stringify(replies[path]), {status: 200})
  }))
  const open = opened()
  await openPath('/w/fuel.csv', 'k')
  await openPath('/w/blob', 'k')
  await openPath('/w/paper.tex', 'k')
  const [csv, blob, tex] = open.mock.calls.map(c => c[0])
  expect([csv.type, csv.encoding, csv.version]).toEqual(['code', 'cp949', 'v1'])
  expect(blob.type).toBe('file')
  expect([tex.type, tex.lang, tex.encoding]).toEqual(['latex', 'latex', undefined])
})
