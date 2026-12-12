import {useEffect, useMemo, useRef} from 'react'
import {definePptxPlugin, PptxEditor} from '@betteroffice/pptx-react'
import ko from '@betteroffice/pptx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps} from './OfficeEditor'

/** A PowerPoint deck in BetterOffice's PPTX editor. Its default faces (and the
 *  Korean ones a slide needs) come from @betteroffice/fonts. */
export default function PptxPane({bytes, name, readOnly, place, onPlace, onEdit, onExport, onSaveKey, onFail}: OfficePaneProps) {
  const ready = useRef(false)
  // The slide in view, followed by a plugin that only reads (the editor's API can go to a slide, not say which).
  const slide = useRef(0)
  const plugins = useMemo(() => [definePptxPlugin({
    id: 'agentboard-place',
    createState: () => null,
    onEvent: context => {
      const at = context.snapshot.selection?.slide ?? context.snapshot.layout?.slide
      if (at) slide.current = at
    },
  })], [])
  useEffect(() => () => onPlace(null), [onPlace])
  return <PptxEditor file={bytes} fileName={name} fonts={[]} readOnly={readOnly} i18n={ko} downloadOnSave={false} className="office-editor"
    initialSlide={place && 'slide' in place ? place.slide : undefined} plugins={plugins}
    onSaveRequest={() => { onSaveKey(); return false }}
    onDocumentChange={() => { if (ready.current && !readOnly) onEdit() }}
    onReady={api => {
      ready.current = true
      onPlace(() => slide.current ? {slide: slide.current} : null)
      onExport({bytes: () => api.save()})
      return () => onExport(null)
    }}
    onError={error => {
      if (!ready.current) onFail(error.message)
      else useToasts.getState().push(`파워포인트 편집기: ${error.message}`)
    }}/>
}
