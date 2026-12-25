import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {useStore, type ViewerTab} from '../../store'
import {usePageKeys} from './pageKeys'
import {ViewerPane} from './ViewerPane'

vi.mock('../Terminal/InputCard', () => ({InputCard: () => null}))
vi.mock('../Terminal/TerminalPane', () => ({TerminalPane: () => null}))
// A PDF of `count` pages, laid out by hand below (jsdom has no layout).
const pdf = vi.hoisted(() => ({count: 5}))
vi.mock('../pdfCache', () => {
  const page = (n: number) => ({pageNumber: n, getViewport: ({scale}: {scale: number}) => ({width: 600 * scale, height: 800 * scale}),
    getAnnotations: async () => [], getTextContent: async () => ({items: []})})
  const value = () => ({document: {}, pages: Array.from({length: pdf.count}, (_, i) => page(i + 1)), bytes: 1, signature: 's'})
  const kept = value()
  return {peekPdf: () => kept, acquirePdf: () => ({ready: Promise.resolve(kept), release() {}})}
})

const KEY = JSON.stringify(['local', '/w'])
const pdfTab = (path: string): ViewerTab => ({id: path, path, name: path.slice(3), type: 'pdf', content: `/api/file-raw?path=${path}`, lang: ''})
let root: Root, host: HTMLDivElement, pageHeight = 1000, room = 0
beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear(); pageHeight = 1000; room = 0
  vi.stubGlobal('matchMedia', () => ({matches: false, addEventListener() {}, removeEventListener() {}}))
  vi.stubGlobal('ResizeObserver', class {observe() {} unobserve() {} disconnect() {}})
  vi.stubGlobal('IntersectionObserver', class {observe() {} unobserve() {} disconnect() {}})
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {status: 404})))
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.page ? (Number(this.dataset.page) - 1) * pageHeight : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.dataset.page ? pageHeight : 0 })
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => 700)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => 600)
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(() => 600 + room)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const draw = async (...paths: string[]) => {
  useStore.setState({workspaceHost: 'local', workspaceCwd: '/w', activeId: null, hiddenSessions: [], sessions: {},
    _restoredWorkspaces: {[KEY]: true}, _viewerState: {[KEY]: {tabs: paths.map(pdfTab), activeTabId: paths[0]}}})
  await act(async () => root.render(createElement('div', null, createElement('input', {id: 'talk'}), createElement(ViewerPane))))
}
const press = (key: string, on: Element = document.activeElement!, more = {}) => {
  const event = new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true, ...more})
  act(() => { on.dispatchEvent(event) })
  return event.defaultPrevented
}
const page = () => host.querySelector<HTMLInputElement>('.doc-page-input')!.value
const view = () => host.querySelector<HTMLElement>('.pdf-pages')!

it('gives a PDF the keyboard as it opens, and ← → turn its pages up to its ends', async () => {
  await draw('/w/a.pdf')
  expect(document.activeElement).toBe(view())
  expect(press('ArrowLeft')).toBe(false)
  press('ArrowRight'); press('ArrowRight')
  expect([page(), view().scrollTop]).toEqual(['3', 2000])
  press('ArrowLeft')
  expect(page()).toBe('2')
  for (let i = 0; i < 9; i++) press('ArrowRight')
  expect(page()).toBe('5')
  // From a button of its toolbar, or with the focus nowhere, as well.
  press('ArrowLeft', host.querySelector('button[aria-label="축소"]')!)
  press('ArrowLeft', document.body)
  expect(page()).toBe('3')
})

it('leaves ↑ ↓ to scrolling unless the page shows whole, and → to a zoomed page until its edge', async () => {
  await draw('/w/a.pdf')
  expect(press('ArrowDown')).toBe(false)
  pageHeight = 500   // a slide
  expect(press('ArrowDown')).toBe(true)
  expect(page()).toBe('2')
  press('ArrowUp')
  room = 300
  expect(press('ArrowRight')).toBe(false)
  expect(page()).toBe('1')
  view().scrollLeft = 300
  expect(press('ArrowRight')).toBe(true)
  expect(page()).toBe('2')
})

it('takes no arrow that is typed, meant for a menu or held with another key', async () => {
  await draw('/w/a.pdf')
  const input = host.querySelector<HTMLInputElement>('.doc-page-input')!
  act(() => input.focus())
  expect(press('ArrowRight')).toBe(false)
  act(() => input.blur())
  const menu = document.createElement('div'); menu.innerHTML = '<div role="menu"><button>종료</button></div>'; host.append(menu)
  expect(press('ArrowRight', menu.querySelector('button')!)).toBe(false)
  for (const held of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) expect(press('ArrowRight', view(), {[held]: true})).toBe(false)
  expect(page()).toBe('1')
})

it('does not take the keyboard from a message being typed', async () => {
  await draw('/w/a.pdf', '/w/b.pdf')
  const talk = host.querySelector<HTMLInputElement>('#talk')!
  act(() => talk.focus())
  await act(async () => useStore.getState().setActiveTab('/w/b.pdf'))
  expect(document.activeElement).toBe(talk)
})

it('answers only in the pane in use, and before an editor\'s caret where asked to', () => {
  const turns: string[] = [], caret = vi.fn()
  const View = ({name, first}: {name: string; first?: boolean}) => {
    const ref = {current: null as HTMLDivElement | null}
    usePageKeys({get current() { return host.querySelector<HTMLDivElement>(`#${name}`) }}, by => { turns.push(`${name}${by}`); return true }, first ? {first, own: '.stage'} : {})
    return createElement('div', {id: name, ref}, createElement('div', {className: 'stage'}, createElement('textarea', {onKeyDown: caret})), createElement('textarea', {className: 'comment'}))
  }
  act(() => root.render(createElement('div', null,
    createElement('div', {className: 'leaf-pane focused-pane'}, createElement(View, {name: 'deck', first: true})),
    createElement('div', {className: 'leaf-pane'}, createElement(View, {name: 'other'})))))
  const deck = host.querySelector('#deck')!
  press('ArrowRight', deck.querySelector('.stage textarea')!)
  expect(turns).toEqual(['deck1'])
  expect(caret).not.toHaveBeenCalled()
  press('ArrowRight', deck.querySelector('.comment')!)
  expect(turns).toEqual(['deck1'])
})
