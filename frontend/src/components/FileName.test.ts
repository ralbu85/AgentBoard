import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, expect, it, vi} from 'vitest'
import {CutName, FileName, WholeName, isCut, nameParts} from './FileName'

it('keeps what tells versions apart, the end of the name, out of the cut', () => {
  expect(nameParts('축계_FMEA 연계_rev.1.0_KIMM_1217.xlsx')).toEqual(['축계_FMEA 연계_rev.1.0', '_KIMM_1217', '.xlsx'])
  expect(nameParts('연구계획서_최종수정본_2차.docx')).toEqual(['연구계획서_최종', '수정본_2차', '.docx'])
  // A short one has no middle to lose.
  expect(nameParts('main.tex')).toEqual(['main', '', '.tex'])
  expect(nameParts('.gitignore')).toEqual(['.gitig', 'nore', ''])
  expect(nameParts('')).toEqual(['', '', ''])
})

it('never cuts through a syllable that a Mac spelled in pieces', () => {
  const name = '한글문서이름정리본.hwp'.normalize('NFD'), [head, end, extension] = nameParts(name)
  expect([head, end].map(part => part.normalize('NFC'))).toEqual(['한글문서', '이름정리본'])
  expect(head + end + extension).toBe(name)
})

it('shows the name unchanged, whole or cut', () => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  const name = 'a__b-c.d e_최종 (2).tar.gz', host = document.createElement('div'), root = createRoot(host)
  for (const Shown of [CutName, FileName, WholeName]) {
    act(() => root.render(createElement(Shown, {name})))
    expect(host.textContent).toBe(name)
  }
  expect(host.querySelectorAll('wbr').length).toBeGreaterThan(3)
  // One line or more is the styles' to say; short of its middle is what is measured.
  act(() => root.render(createElement(FileName, {name})))
  expect(host.querySelector('.cut-name.roomy')).not.toBeNull()
  expect(isCut(host)).toBe(false)
  act(() => root.unmount())
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
it('closes the name up around one …, by the room it has, and leaves the text itself whole', () => {
  // Every letter 10px wide, the … at most 16.
  let room = 0, resized = () => {}
  const seen = new Set<Element>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(tell: (entries: object[]) => void) { resized = () => tell([...seen].map(target => ({target}))) }
    observe(target: Element) { seen.add(target) }
    unobserve(target: Element) { seen.delete(target) }
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => room)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({width: room}) as DOMRect)
  let extension = true
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) { return (extension || this.className !== 'cut-extension' ? [{}] : []) as unknown as DOMRectList })
  Range.prototype.getBoundingClientRect = function () { return {width: this.toString().length * 10} as DOMRect }
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({fontSize: '16px'} as CSSStyleDeclaration)
  const name = '축계_FMEA 연계_rev.1.0_KIMM_1217.xlsx', host = document.createElement('div'), root = createRoot(host)
  act(() => root.render(createElement(FileName, {name})))
  const at = (px: number) => { room = px; resized(); return host.querySelector<HTMLElement>('.cut-name')!.dataset.cut }
  expect(at(name.length * 10)).toBeUndefined()
  expect(isCut(host)).toBe(false)
  expect(at(270)).toBe('축계_FMEA 연계…_KIMM_1217.xlsx')
  expect(isCut(host)).toBe(true)
  expect(at(150)).toBe('축계_FM…217.xlsx')   // the end gives way too, before the beginning is gone
  expect(at(16)).toBe('…')
  // A narrow tab leaves the extension out.
  extension = false
  expect(at(150)).toBe('축계_FM…IMM_1217')
  expect(at(0)).toBeUndefined()   // on more lines, or out of sight
  expect(host.textContent).toBe(name)
  act(() => root.unmount())
  expect(seen.size).toBe(0)
})
