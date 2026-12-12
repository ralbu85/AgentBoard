import {extOf} from './openFile'

/** Which of BetterOffice's editors opens a file (OfficeEditor), apart from the editor itself so it loads only with one. */
export type OfficeKind = 'docx' | 'xlsx' | 'pptx'

const KINDS: Record<string, OfficeKind> = {
  docx: 'docx', doc: 'docx', odt: 'docx', rtf: 'docx',
  xlsx: 'xlsx', xlsm: 'xlsx', xls: 'xlsx', ods: 'xlsx',
  pptx: 'pptx', ppt: 'pptx', odp: 'pptx',
}
const LEGACY = new Set(['doc', 'odt', 'rtf', 'xls', 'ods', 'ppt', 'odp'])

export const officeKindOf = (name: string): OfficeKind | null => KINDS[extOf(name)] || null
/** An old format, opened read-only from the OOXML copy LibreOffice makes of it (`/api/office-convert`). */
export const isLegacyOffice = (name: string) => LEGACY.has(extOf(name))
