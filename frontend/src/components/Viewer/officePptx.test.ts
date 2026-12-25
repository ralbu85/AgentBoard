import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {expect, it, vi} from 'vitest'

// The editor, as far as the arrows go: its stage and hidden text field, a plugin told what is
// picked, and an API that goes to a slide and says whether there is one.
const editor = vi.hoisted(() => ({plugin: null as any, went: [] as number[], slides: 3, caret: vi.fn()}))
vi.mock('@betteroffice/pptx-i18n/ko', () => ({default: {}}))
vi.mock('@betteroffice/pptx-react', async () => {
  const {createElement: h, useEffect} = await import('react')
  return {
    definePptxPlugin: (plugin: unknown) => (editor.plugin = plugin),
    PptxEditor: ({onReady}: any) => {
      useEffect(() => { onReady({save: async () => new Uint8Array(), goToSlide: async (n: number) => { editor.went.push(n); return n <= editor.slides }}) }, [])
      return h('div', null, h('input', {className: 'font-size'}), h('div', {role: 'application', tabIndex: 0}, h('textarea', {onKeyDown: editor.caret})))
    },
  }
})
import PptxPane from './officePptx'

it('changes slides with the arrows, and leaves them to what is picked while editing', async () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host), none = () => {}
  const draw = (readOnly: boolean) => act(async () => root.render(createElement('div', {className: 'leaf-pane focused-pane'}, createElement(PptxPane, {bytes: new Uint8Array(), name: 'a.pptx', readOnly, place: null,
    onPlace: none, onEdit: none, onExport: none, onSaveKey: none, onFail: none, marksKey: '', toolbar: null}))))
  const pick = (kind: string, slide: number) => editor.plugin.onEvent({snapshot: {selection: {slide, target: {kind}}, layout: {slide}}})
  const press = (key: string, on: Element) => act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})) })
  await draw(true)
  const stage = host.querySelector('[role=application]')!, text = host.querySelector('textarea')!
  expect(document.activeElement).toBe(stage)
  pick('text', 1)   // a click on a slide's words, while reading
  await press('ArrowRight', text); await press('ArrowDown', stage); await press('ArrowRight', stage)
  expect(editor.went).toEqual([2, 3, 4])   // there is no fourth
  await press('ArrowLeft', stage)
  expect(editor.went).toEqual([2, 3, 4, 2])
  expect(editor.caret).not.toHaveBeenCalled()
  await draw(false)
  editor.went = []
  await press('ArrowRight', text)
  expect(editor.went).toEqual([])
  expect(editor.caret).toHaveBeenCalledTimes(1)
  pick('slide', 2)
  await press('ArrowRight', text); await press('ArrowLeft', host.querySelector('.font-size')!)
  expect(editor.went).toEqual([3])
  act(() => root.unmount()); host.remove()
})
