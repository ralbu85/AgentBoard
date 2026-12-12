import {useEffect, useRef} from 'react'
import {configureDefaultFonts, DocxEditor} from '@betteroffice/docx-react'
import '@betteroffice/docx-react/styles.css'
import ko from '@betteroffice/docx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps} from './OfficeEditor'

// Its layout measures with the bundled faces (metric twins of the Office fonts; Noto for Korean), fetched as needed.
configureDefaultFonts({load: () => import('@betteroffice/fonts')})

/** A Word document in BetterOffice's DOCX editor: pages laid out as Word does. */
export default function DocxPane({bytes, name, readOnly, place, onPlace, onEdit, onExport, onSaveKey, onFail}: OfficePaneProps) {
  const ready = useRef(false)
  useEffect(() => () => onPlace(null), [onPlace])
  return <DocxEditor documentBuffer={bytes} documentName={name} readOnly={readOnly} mode={readOnly ? 'viewing' : 'editing'}
    i18n={ko} showRuler={false} downloadOnSave={false}
    onSaveRequest={() => { onSaveKey(); return false }}
    onDocumentChange={() => { if (ready.current && !readOnly) onEdit() }}
    onReady={api => {
      ready.current = true
      // A later page waits for the layout to reach it.
      if (place && 'page' in place && place.page > 1) api.scrollToPage(place.page)
      onPlace(() => ({page: api.getCurrentPage()}))
      onExport({bytes: async () => {
        const out = await api.save()
        if (!out) throw new Error('편집기가 문서를 내보내지 못했습니다.')
        return new Uint8Array(out)
      }})
    }}
    onError={(error, info) => {
      if (!ready.current && !info?.recoverable) onFail(error.message)
      else useToasts.getState().push(`워드 편집기: ${error.message}`)
    }}/>
}
