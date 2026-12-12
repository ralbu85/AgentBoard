import {useRef} from 'react'
import {PptxEditor} from '@betteroffice/pptx-react'
import ko from '@betteroffice/pptx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps} from './OfficeEditor'

/** A PowerPoint deck in BetterOffice's PPTX editor. Its default faces (and the
 *  Korean ones a slide needs) come from @betteroffice/fonts. */
export default function PptxPane({bytes, name, readOnly, onEdit, onExport, onSaveKey, onFail}: OfficePaneProps) {
  const ready = useRef(false)
  return <PptxEditor file={bytes} fileName={name} fonts={[]} readOnly={readOnly} i18n={ko} downloadOnSave={false} className="office-editor"
    onSaveRequest={() => { onSaveKey(); return false }}
    onDocumentChange={() => { if (ready.current && !readOnly) onEdit() }}
    onReady={api => {
      ready.current = true
      onExport({bytes: () => api.save()})
      return () => onExport(null)
    }}
    onError={error => {
      if (!ready.current) onFail(error.message)
      else useToasts.getState().push(`파워포인트 편집기: ${error.message}`)
    }}/>
}
