import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {expect, it} from 'vitest'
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
  Object.defineProperty(host.querySelector('.cut-name')!.firstChild!, 'scrollWidth', {value: 90})
  expect(isCut(host)).toBe(true)
  act(() => root.unmount())
})
