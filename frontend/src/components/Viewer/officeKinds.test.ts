import {expect, it} from 'vitest'
import {isLegacyOffice, officeKindOf} from './officeKinds'
import {OFFICE} from './openFile'

it('sends Word, Excel and PowerPoint files to their editor, old formats read-only', () => {
  expect(['보고서.docx', 'fuel.XLSX', 'macro.xlsm', 'deck.pptx', 'old.doc', 'old.xls', 'old.ppt', 'memo.odt', 'note.rtf', 'calc.ods', 'show.odp']
    .map(officeKindOf)).toEqual(['docx', 'xlsx', 'xlsx', 'pptx', 'docx', 'xlsx', 'pptx', 'docx', 'docx', 'xlsx', 'pptx'])
  expect(officeKindOf('paper.hwp')).toBeNull()
  expect(officeKindOf('data.csv')).toBeNull()
  expect(['a.docx', 'a.xlsx', 'a.pptx'].some(isLegacyOffice)).toBe(false)
  expect(['a.doc', 'a.xls', 'a.ppt', 'a.odt'].every(isLegacyOffice)).toBe(true)
  // Every one of them, and Hangul, opens as a file tab.
  for (const ext of ['docx', 'xlsx', 'xlsm', 'pptx', 'doc', 'xls', 'ppt', 'odt', 'rtf', 'ods', 'odp', 'hwp', 'hwpx']) expect(OFFICE.has(ext)).toBe(true)
})
