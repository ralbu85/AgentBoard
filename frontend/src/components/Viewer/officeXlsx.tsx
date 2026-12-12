import {useRef} from 'react'
import {XlsxEditor} from '@betteroffice/xlsx-react'
import ko from '@betteroffice/xlsx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps} from './OfficeEditor'

/** An Excel workbook in BetterOffice's XLSX editor: its grid, formulas and charts. */
export default function XlsxPane({bytes, name, readOnly, onEdit, onExport, onSaveKey, onFail}: OfficePaneProps) {
  const ready = useRef(false)
  return <XlsxEditor file={bytes} fileName={name} readOnly={readOnly} i18n={ko} downloadOnSave={false} className="office-editor"
    onSaveRequest={() => { onSaveKey(); return false }}
    onChange={() => { if (ready.current && !readOnly) onEdit() }}
    onReady={api => {
      ready.current = true
      onExport({bytes: async () => {
        const out = await api.save()
        if (!out) throw new Error('편집기가 문서를 내보내지 못했습니다.')
        return out
      }})
      return () => onExport(null)
    }}
    onError={error => {
      if (!ready.current) onFail(error.message)
      else useToasts.getState().push(`엑셀 편집기: ${error.message}`)
    }}/>
}
