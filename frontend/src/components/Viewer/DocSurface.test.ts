import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {DocSurface, showLineOf} from './DocSurface'
import {useStore, type ViewerTab} from '../../store'
import {api} from '../../api'
import {noteOnDisk} from '../../fileReads'
import {EditorView} from '@codemirror/view'

const KEY = JSON.stringify(['local', '/lec'])
const SRC = '# Week 1\n\nIntro **text** here.\n\n- one\n- [ ] two\n'
let root: Root, host: HTMLDivElement, saves: ReturnType<typeof vi.fn>, unsubscribe = () => {}

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('fetch', vi.fn(async () => ({ok: false})))   // the disk watcher sees nothing new
  let n = 0
  saves = vi.fn(async () => ({ok: true, version: `v${++n}`}))
  vi.spyOn(api, 'saveFile').mockImplementation(saves as typeof api.saveFile)
  localStorage.clear()
  localStorage.setItem('agentboard.doc.edit', '1')   // the old ✎ on: documents open in 편집
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { unsubscribe(); act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const tab = () => useStore.getState()._viewerState[KEY].tabs[0]
const content = () => tab().content
function mount(src = SRC, name = 'w1.qmd', type: ViewerTab['type'] = 'markdown') {
  const first: ViewerTab = {id: 'f', name, path: `/lec/${name}`, content: src, type, lang: type === 'markdown' ? 'markdown' : 'python', version: 'v0', disk: src}
  useStore.setState({_viewerState: {[KEY]: {tabs: [first], activeTabId: 'f'}}})
  // Like ViewerPane: the surface re-renders from the store.
  const render = () => { const current = useStore.getState()._viewerState[KEY]?.tabs[0]; if (current) root.render(createElement(DocSurface, {tab: current, ownerKey: KEY})) }
  act(render)
  unsubscribe = useStore.subscribe(render)
}
const block = (text: string) => [...host.querySelectorAll<HTMLElement>('[data-mb]')].reverse().find(el => el.textContent?.includes(text))!
const editorText = () => host.querySelector<HTMLTextAreaElement>('.md-block-editor-text')
const type = (value: string) => act(() => { const t = editorText()!; t.value = value; t.dispatchEvent(new Event('input', {bubbles: true})) })
const key = (k: string, init: KeyboardEventInit = {}) => act(() => { editorText()!.dispatchEvent(new KeyboardEvent('keydown', {key: k, bubbles: true, cancelable: true, ...init})) })
// Editing where it is rendered: the contenteditable text and its pieces.
const region = () => host.querySelector<HTMLElement>('.md-inline-edit, .md-inline-new')
const piece = (text: string) => [...host.querySelectorAll<HTMLElement>('.md-inline-edit [data-ms]')].find(s => s.textContent?.includes(text))!
const retype = (from: string, to: string) => act(() => { const s = piece(from); s.textContent = s.textContent!.replace(from, to) })
const press = (k: string, init: KeyboardEventInit = {}) => act(() => { region()!.dispatchEvent(new KeyboardEvent('keydown', {key: k, bubbles: true, cancelable: true, ...init})) })
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes(text))!
const flush = () => act(async () => { for (let k = 0; k < 4; k++) await Promise.resolve() })
const wait = (ms: number) => act(() => new Promise(r => setTimeout(r, ms)))

it('edits a paragraph where it is rendered, keeps its markup, saves at once and undoes', async () => {
  mount()
  expect([...host.querySelectorAll('.doc-modes button')].map(b => b.textContent)).toEqual(['보기', '편집', '나란히', '원본'])
  expect(button('편집').getAttribute('aria-pressed')).toBe('true')
  act(() => block('Intro').click())
  expect(region()?.localName).toBe('p')
  expect(region()?.getAttribute('contenteditable')).toBe('plaintext-only')
  expect(editorText()).toBeNull()
  retype('text', 'new')
  retype(' here.', ' words.')
  press('Enter')
  await flush()
  expect(content()).toBe('# Week 1\n\nIntro **new** words.\n\n- one\n- [ ] two\n')
  expect(saves).toHaveBeenCalledWith('/lec/w1.qmd', content(), 'v0', undefined)
  expect(tab().dirty).toBe(false)
  expect(host.querySelector('.doc-save')?.textContent).toBe('저장됨')
  expect(region()).toBeNull()
  expect(block('Intro').querySelector('strong')?.textContent).toBe('new')
  act(() => button('되돌리기').click())
  await flush()
  expect(content()).toBe(SRC)
  expect(saves).toHaveBeenLastCalledWith('/lec/w1.qmd', SRC, 'v1', undefined)
})

it('edits a list item and its heading in place and adds a same-level item with Ctrl+Enter', async () => {
  mount()
  act(() => block('Week').click())
  retype('Week 1', 'Week One')
  press('Escape')
  await flush()
  expect(content()).toBe(SRC.replace('# Week 1', '# Week One'))
  act(() => block('one').click())
  expect(region()?.closest('li')).toBe(block('one'))
  press('Enter', {ctrlKey: true})
  expect(region()?.localName).toBe('li')
  expect(region()?.classList.contains('md-inline-new')).toBe(true)
  act(() => { region()!.textContent = 'three' })
  press('Enter')
  await flush()
  expect(content()).toBe('# Week One\n\nIntro **text** here.\n\n- one\n- three\n- [ ] two\n')
  act(() => block('two').click())
  retype('two', 'second')
  press('Enter')
  await flush()
  expect(content()).toContain('\n- [ ] second\n')
})

it('keeps the text on Escape, drops it only with 취소, deletes and toggles tasks', async () => {
  mount()
  act(() => block('Intro').click())
  retype(' here.', ' kept.')
  press('Escape')
  await flush()
  expect(content()).toContain('\nIntro **text** kept.\n')
  act(() => block('Intro').click())
  retype('Intro', 'dropped')
  act(() => button('취소').click())
  expect(content()).toContain('\nIntro **text** kept.\n')
  expect(region()).toBeNull()
  expect(block('Intro').textContent).toBe('Intro text kept.')
  act(() => block('Intro').click())
  act(() => button('삭제').click())
  await flush()
  expect(content()).toBe('# Week 1\n\n- one\n- [ ] two\n')
  act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
  expect(content()).toBe('# Week 1\n\n- one\n- [x] two\n')
})

it('opens the markdown for 원문 and for blocks that are not text', async () => {
  mount(SRC + '\n```python\nx = 1\n```\n')
  act(() => block('Intro').click())
  retype('Intro', 'Opening')
  act(() => button('원문').click())
  expect(region()).toBeNull()
  expect(editorText()?.value).toBe('Opening **text** here.')
  type('Opening **text** here, with $x$.')
  key('Enter', {shiftKey: true})   // not a save
  expect(editorText()).not.toBeNull()
  key('Enter')
  await flush()
  expect(content()).toContain('\nOpening **text** here, with $x$.\n')
  act(() => block('x = 1').click())
  expect(region()).toBeNull()
  expect(editorText()?.value).toBe('```python\nx = 1\n```')
  act(() => button('취소').click())
})

it('autosaves source typing a second after it stops', async () => {
  mount('x = 1\n', 'a.py', 'code')
  expect(host.querySelector('.doc-modes')).toBeNull()   // code has only its source
  act(() => useStore.getState().updateTab('f', 'x = 2\n', KEY))
  expect(host.querySelector('.doc-save')?.textContent).toBe('수정됨')
  await wait(500)
  expect(saves).not.toHaveBeenCalled()
  await wait(700)
  expect(saves).toHaveBeenCalledWith('/lec/a.py', 'x = 2\n', 'v0', undefined)
  expect(tab().dirty).toBe(false)
})

it('follows an agent write on disk, but only once the open editor is closed', async () => {
  const disk = {signature: '', content: ''}
  vi.stubGlobal('fetch', vi.fn(async (url: string) => !disk.signature ? {ok: false}
    : {ok: true, json: async () => url.startsWith('/api/file-stat') ? {signature: disk.signature} : {content: disk.content, version: 'v9'}}))
  mount()
  act(() => block('Intro').click())
  disk.signature = 's1'; disk.content = '# Week 1\n\nAgent rewrote this.\n'
  await wait(1100)
  expect(content()).toBe(SRC)
  expect(region()).not.toBeNull()
  act(() => button('취소').click())
  await wait(1100)
  expect(content()).toBe('# Week 1\n\nAgent rewrote this.\n')
  await wait(10)
  expect(block('Agent rewrote')).toBeTruthy()
})

it('stops autosave and asks when the tab and the file both changed', async () => {
  const disk = {signature: '', content: ''}
  vi.stubGlobal('fetch', vi.fn(async (url: string) => !disk.signature ? {ok: false}
    : {ok: true, json: async () => url.startsWith('/api/file-stat') ? {signature: disk.signature} : {content: disk.content, version: 'v9'}}))
  saves.mockImplementation(async () => ({ok: false, conflict: true, error: 'changed'}))
  vi.stubGlobal('confirm', () => true)
  mount('x = 1\n', 'a.py', 'code')
  act(() => useStore.getState().updateTab('f', 'x = mine\n', KEY))
  disk.signature = 's1'; disk.content = 'x = agent\n'
  await wait(1200)
  expect(host.querySelector('.doc-banner')?.textContent).toContain('같은 곳을 서로 다르게')
  expect(host.querySelector('.doc-save')?.textContent).toBe('저장 멈춤')
  const calls = saves.mock.calls.length
  act(() => useStore.getState().updateTab('f', 'x = mine 2\n', KEY))
  await wait(1200)
  expect(saves.mock.calls.length).toBe(calls)   // no retry loop against the agent's write
  await act(async () => { button('디스크 버전 불러오기').click(); await Promise.resolve(); await Promise.resolve() })
  await flush()
  expect(content()).toBe('x = agent\n')
  expect(host.querySelector('.doc-banner')).toBeNull()
})

// A file an agent also writes, behind the same version check as the server.
function sharedFile(initial: string, {watched = true} = {}) {
  const disk = {content: initial, version: 'v0', n: 0}
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/file-stat')
    ? (watched ? {ok: true, json: async () => ({signature: disk.version})} : {ok: false})
    : url.startsWith('/api/file?') ? {ok: true, json: async () => ({content: disk.content, version: disk.version})} : {ok: false}))
  saves.mockImplementation(async (_path: string, text: string, version?: string) => {
    if (version !== disk.version) return {ok: false, conflict: true, error: 'changed'}
    disk.content = text; disk.version = `s${++disk.n}`
    return {ok: true, version: disk.version}
  })
  return {disk, agentWrites: (text: string) => { disk.content = text; disk.version = `a${++disk.n}` }}
}

it('keeps an agent\'s write and the tab\'s unsaved change when they are on different lines', async () => {
  const {disk, agentWrites} = sharedFile('a\nb\nc\n')
  mount('a\nb\nc\n', 'a.py', 'code')
  act(() => useStore.getState().updateTab('f', 'A\nb\nc\n', KEY))
  agentWrites('a\nb\nC\n')
  await vi.waitFor(() => expect(disk.content).toBe('A\nb\nC\n'), {timeout: 4000})
  await flush()
  expect(content()).toBe('A\nb\nC\n')
  expect(tab().dirty).toBe(false)
  expect(host.querySelector('.doc-banner')).toBeNull()
})

it('saves an edit made in an older copy into the agent\'s newer version', async () => {
  // The poll hasn't seen the agent's write (an open editor holds it), so the save is refused first.
  const {disk, agentWrites} = sharedFile(SRC, {watched: false})
  mount()
  agentWrites(SRC.replace('- one', '- one (agent)'))
  act(() => block('Intro').click())
  retype('text', 'new')
  press('Enter')
  await vi.waitFor(() => expect(disk.content).toBe('# Week 1\n\nIntro **new** here.\n\n- one (agent)\n- [ ] two\n'))
  await flush()
  expect(content()).toBe(disk.content)
  expect(host.querySelector('.doc-save')?.textContent).toBe('저장됨')
  expect(button('되돌리기').disabled).toBe(true)   // undo would take the agent's line back out
})

it('marks what an agent changed, in the source and the rendered page, until 확인', async () => {
  localStorage.setItem('agentboard.doc.view.markdown', 'split')
  const {agentWrites} = sharedFile(SRC)
  mount()
  agentWrites(SRC.replace('Intro **text** here.', 'Intro **better text** here.'))
  await vi.waitFor(() => expect(content()).toContain('better'), {timeout: 4000})
  await wait(200)   // 나란히 draws the page once the text holds still
  expect(block('better').classList.contains('md-changed')).toBe(true)
  expect(block('Week').classList.contains('md-changed')).toBe(false)
  expect(host.querySelector('.cm-changed-line')?.textContent).toContain('better')
  expect([...host.querySelectorAll('.cm-changed-word')].map(w => w.textContent).join('')).toBe('better ')
  expect(host.querySelector('.cm-change-was')?.textContent).toContain('Intro **text** here.')
  expect(host.querySelector('.doc-changes-count')?.textContent).toContain('바뀐 곳 1')
  act(() => button('확인').click())
  expect(host.querySelector('.md-changed, .cm-changed-line, .cm-change-was, .doc-changes')).toBeNull()
})

it('되돌리기 puts back what the agent replaced, as an edit that saves', async () => {
  localStorage.setItem('agentboard.doc.view.markdown', 'source')
  const {disk, agentWrites} = sharedFile(SRC)
  mount()
  agentWrites(SRC.replace('- one', '- one (agent)'))
  await vi.waitFor(() => expect(content()).toContain('(agent)'), {timeout: 4000})
  await flush()
  act(() => [...host.querySelectorAll<HTMLButtonElement>('.cm-change-was button')].find(b => b.textContent === '되돌리기')!.click())
  expect(content()).toBe(SRC)
  expect(host.querySelector('.cm-change-was, .doc-changes')).toBeNull()
  await vi.waitFor(() => expect(disk.content).toBe(SRC), {timeout: 3000})
})

it('새로고침 reads an HTML file from disk at once, not the copy the tab holds', async () => {
  localStorage.removeItem('agentboard.doc.mode.html')
  mount('<p>old</p>', 'deck.html', 'code')
  await vi.waitFor(() => expect(host.querySelector('iframe')?.getAttribute('srcdoc')).toContain('old'))
  // The poll has seen nothing (an open editor holds it); only a direct read finds the agent's write.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/file?')
    ? {ok: true, json: async () => ({content: '<p>agent</p>', version: 'v9'})} : {ok: false}))
  await act(async () => { button('새로고침').click() })
  await flush()
  expect(content()).toBe('<p>agent</p>')
  expect(host.querySelector('iframe')?.getAttribute('srcdoc')).toContain('agent')
})

it('새로고침 reads a Markdown file from disk at once and fetches its pictures again', async () => {
  mount('Old.\n\n![](fig.png)\n', 'notes.md')
  const picture = () => host.querySelector('.md-rendered img')?.getAttribute('src')
  expect(picture()).toBe(`/api/file-raw?path=${encodeURIComponent('/lec/fig.png')}`)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/file?')
    ? {ok: true, json: async () => ({content: 'Agent.\n\n![](fig.png)\n', version: 'v9'})} : {ok: false}))
  await act(async () => { button('새로고침').click() })
  await flush()
  expect(content()).toBe('Agent.\n\n![](fig.png)\n')
  await vi.waitFor(() => expect(host.querySelector('.md-rendered')?.textContent).toContain('Agent.'))
  // A redrawn figure keeps its file name; a new address makes the browser fetch it again.
  expect(new URL(picture()!, location.origin).searchParams.get('path')).toBe('/lec/fig.png')
  expect(picture()).toContain('_r=1')
})

it('previews an HTML page with its project\'s files and opens a linked page in a tab', async () => {
  localStorage.removeItem('agentboard.doc.mode.html')
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/preview-base?')
    ? {ok: true, json: async () => ({prefix: '/api/preview/T/', dir: 'decks/', root: '/lec'})}
    : url.startsWith('/api/file?') ? {ok: true, json: async () => ({content: '<p>next</p>', version: 'v3'})} : {ok: false}))
  mount('<img src="fig.png"><a href="next.html">next</a>', 'deck.html', 'code')
  const frame = () => host.querySelector('iframe')!
  await vi.waitFor(() => expect(frame().getAttribute('srcdoc')).toContain(`<base href="${location.origin}/api/preview/T/decks/">`))
  const token = /"token":"([^"]+)"/.exec(frame().getAttribute('srcdoc')!)![1]
  act(() => { window.dispatchEvent(new MessageEvent('message', {source: frame().contentWindow, data: {t: 'open', href: `${location.origin}/api/preview/T/decks/next.html`, __ab: token}})) })
  await vi.waitFor(() => expect(useStore.getState()._viewerState[KEY].tabs.map(t => t.path)).toContain('/lec/decks/next.html'))
})

it('shows a Quarto file\'s includes and opens linked documents in tabs', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === `/api/file?path=${encodeURIComponent('/lec/_kit.qmd')}`
    ? {ok: true, json: async () => ({content: '## 준비물\n\nPython.\n', version: 'k1'})}
    : url.startsWith('/api/file?') ? {ok: true, json: async () => ({content: '# 2주차\n', version: 'v5'})} : {ok: false}))
  mount('# 1주차\n\n{{< include _kit.qmd >}}\n\n[다음 주](w2.qmd)\n')
  await vi.waitFor(() => expect(host.querySelector('.qmd-include h2')?.textContent).toBe('준비물'))
  act(() => host.querySelector<HTMLElement>('a[href="w2.qmd"]')!.click())
  await vi.waitFor(() => expect(useStore.getState()._viewerState[KEY].tabs.map(t => t.path)).toContain('/lec/w2.qmd'))
  act(() => host.querySelector<HTMLElement>('[data-open-file]')!.click())
  await vi.waitFor(() => expect(useStore.getState()._viewerState[KEY].tabs.map(t => t.path)).toContain('/lec/_kit.qmd'))
  expect(region()).toBeNull()   // following a link is not an edit
})

it('원문 in the HTML preview shows that element in the source, selected', async () => {
  localStorage.removeItem('agentboard.doc.mode.html')
  const page = '<h1>Title</h1>\n<p>Some <b>text</b></p>\n'
  mount(page, 'deck.html', 'code')
  const frame = () => host.querySelector('iframe')!
  await vi.waitFor(() => expect(frame().getAttribute('srcdoc')).toContain('Title'))
  const token = /"token":"([^"]+)"/.exec(frame().getAttribute('srcdoc')!)![1]
  act(() => { window.dispatchEvent(new MessageEvent('message', {source: frame().contentWindow, data: {t: 'source', i: 1, tag: 'p', __ab: token}})) })
  await vi.waitFor(() => expect(host.querySelector('.cm-editor')).not.toBeNull())
  expect(button('나란히').getAttribute('aria-pressed')).toBe('true')
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!
  const {from, to} = view.state.selection.main
  expect(page.slice(from, to)).toBe('<p>Some <b>text</b></p>')
})

it('reads only in 보기: a click opens no editor and a checkbox stays as it is', async () => {
  mount()
  act(() => button('보기').click())
  expect(localStorage.getItem('agentboard.doc.view.markdown')).toBe('view')
  expect(host.querySelector('.doc-tool')?.textContent ?? '').not.toContain('되돌리기')
  act(() => block('Intro').click())
  expect(region()).toBeNull()
  expect(editorText()).toBeNull()
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true)
  act(() => button('편집').click())
  act(() => block('Intro').click())
  expect(region()?.localName).toBe('p')
  act(() => button('취소').click())
})

it('saves a dirty file tab when it closes instead of asking', async () => {
  const ask = vi.fn(() => false)
  vi.stubGlobal('confirm', ask)
  mount('x = 1\n', 'a.py', 'code')
  act(() => useStore.getState().updateTab('f', 'x = 3\n', KEY))
  await act(async () => { useStore.getState().closeTab('f', KEY); await Promise.resolve(); await Promise.resolve() })
  await flush()
  expect(ask).not.toHaveBeenCalled()
  expect(saves).toHaveBeenCalledWith('/lec/a.py', 'x = 3\n', 'v0', undefined)
  expect(useStore.getState()._viewerState[KEY].tabs).toEqual([])
})

it('lays a LaTeX file out like every other: one toolbar, the same mode order, a split line that is dragged', () => {
  mount('\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}\n', 'p.tex', 'latex')
  expect([...host.querySelectorAll('.doc-modes button')].map(b => b.textContent)).toEqual(['PDF', '나란히', '원본'])
  expect(button('나란히').getAttribute('aria-pressed')).toBe('true')
  expect(host.querySelectorAll('.doc-toolbar')).toHaveLength(1)
  expect(host.querySelector('.vertical-scroll-rail')).toBeNull()
  const divider = host.querySelector<HTMLElement>('.doc-divider')!
  expect(divider.previousElementSibling?.classList.contains('cm-wrapper')).toBe(true)
  expect(divider.getAttribute('aria-valuenow')).toBe('50')
  act(() => { divider.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true})) })
  expect(divider.getAttribute('aria-valuenow')).toBe('52')
  expect(host.querySelector<HTMLElement>('.doc-body')!.style.getPropertyValue('--src')).toBe('0.52')
  expect(localStorage.getItem('agentboard.doc.split.tex')).toBe('0.520')
  act(() => button('원본').click())
  expect(host.querySelector('.doc-divider')).toBeNull()
})

it('shows a line asked for from elsewhere, in the view the document is in', async () => {
  const shown: string[] = []
  HTMLElement.prototype.scrollIntoView = function () { shown.push(this.textContent!.trim()) }
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList   // CodeMirror measures its text; jsdom has none
  const elsewhere = (line: number, opens = true) => act(async () => { await showLineOf('/lec/w1.qmd', line, async () => opens) })
  // Asked before the tab is there; one that didn't open asks nothing later.
  await elsewhere(1, false)
  mount()
  expect(shown).toEqual([])
  await elsewhere(3)
  expect(shown).toEqual(['Intro text here.'])
  act(() => button('원본').click())
  await elsewhere(6)
  const {state} = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!
  expect(state.doc.lineAt(state.selection.main.head).number).toBe(6)
  await elsewhere(99)
  expect(shown).toHaveLength(1)
  delete (HTMLElement.prototype as {scrollIntoView?: unknown}).scrollIntoView
  delete (Range.prototype as {getClientRects?: unknown}).getClientRects
})

it('draws only the paragraph an agent rewrote: the pictures and the other blocks stay as they are', async () => {
  const src = 'Top.\n\n![](fig.png)\n\nIntro here.\n\nLast one.\n'
  const {agentWrites} = sharedFile(src)
  mount(src, 'w1.md')
  const picture = host.querySelector('.md-rendered img')!, last = block('Last')
  agentWrites(src.replace('Intro here.', 'New first.\n\nIntro rewritten.'))
  await vi.waitFor(() => expect(block('Intro rewritten')).toBeTruthy(), {timeout: 4000})
  expect(host.querySelector('.md-rendered img')).toBe(picture)
  expect(block('Last')).toBe(last)
  // The block below the new one is still edited where it is in the file.
  act(() => last.click())
  retype('Last one.', 'Last edited.')
  press('Enter')
  await flush()
  expect(content()).toBe(src.replace('Intro here.', 'New first.\n\nIntro rewritten.').replace('Last one.', 'Last edited.'))
})

it('fetches a picture again once it was drawn anew, when the text changes or the reader comes back', async () => {
  const src = 'Old.\n\n![](fig.png)\n'
  const {disk, agentWrites} = sharedFile(src)
  let drawn = 'p1'
  const files = fetch
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/file-stat') && url.includes('fig.png') ? {ok: true, json: async () => ({signature: drawn})} : files(url)))
  mount(src, 'w1.md')
  await wait(20)
  const address = () => host.querySelector('.md-rendered img')!.getAttribute('src')
  const first = address()
  agentWrites(disk.content.replace('Old', 'New'))
  await vi.waitFor(() => expect(block('New')).toBeTruthy(), {timeout: 4000})
  await wait(20)
  expect(address()).toBe(first)
  drawn = 'p2'
  agentWrites(disk.content.replace('New', 'Newer'))
  await vi.waitFor(() => expect(address()).toBe(`${first}&_v=p2`), {timeout: 4000})
})

it('takes the text it was reading when the reader left before it came', async () => {
  let answer = () => {}
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.startsWith('/api/file-stat') ? {ok: true, json: async () => ({signature: 's1'})}
    : url.startsWith('/api/file?') ? new Promise(done => { answer = () => done({ok: true, json: async () => ({content: 'Agent.\n', version: 'v9'})}) }) : {ok: false}))
  mount('Old.\n', 'w1.md')
  await flush()
  unsubscribe()
  act(() => root.unmount())
  await act(async () => { answer(); await Promise.resolve() })
  await flush()
  expect(content()).toBe('Agent.\n')
  expect(tab().dirty).toBe(false)
  root = createRoot(host)
})

it('says so while an open edit holds an agent\'s write, and an untouched editor holds it only briefly', async () => {
  const {agentWrites} = sharedFile(SRC)
  mount()
  await wait(20)
  act(() => block('Intro').click())
  retype('text', 'mine')
  agentWrites(SRC.replace('- one', '- one (agent)'))
  await vi.waitFor(() => expect(host.querySelector('.doc-toolbar')?.textContent).toContain('새 내용 있음'), {timeout: 4000})
  expect(block('one').textContent).not.toContain('(agent)')
  press('Enter')
  await vi.waitFor(() => expect(block('one').textContent).toContain('(agent)'), {timeout: 4000})
  expect(content()).toContain('Intro **mine** here.')
  await vi.waitFor(() => expect(host.querySelector('.doc-toolbar')?.textContent).not.toContain('새 내용 있음'), {timeout: 4000})
  // Opened by a click and left alone.
  act(() => block('Intro').click())
  expect(region()).not.toBeNull()
  const now = Date.now
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 6000)
  agentWrites(content().replace('(agent)', '(agent again)'))
  await vi.waitFor(() => expect(block('one').textContent).toContain('(agent again)'), {timeout: 4000})
  expect(region()).toBeNull()
})

it('asks for a file\'s text once: what the tab was just given is not read again', async () => {
  const asked: string[] = []
  let signature = 's1'
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url.split('?')[0])
    return {ok: true, json: async () => url.startsWith('/api/file-stat') ? {signature} : {content: '# 새 제목\n', version: 'v1', signature}}
  }))
  noteOnDisk('/lec/w1.qmd', 'v0', 's1')   // as opening it does
  mount()
  await flush()
  expect(asked.filter(url => url === '/api/file')).toEqual([])
  signature = 's2'
  await wait(1100)
  expect([asked.filter(url => url === '/api/file').length, content()]).toEqual([1, '# 새 제목\n'])
})
