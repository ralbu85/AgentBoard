import {useEffect, useMemo, useRef} from 'react'
import {definePptxPlugin, PptxEditor} from '@betteroffice/pptx-react'
import ko from '@betteroffice/pptx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps} from './OfficeEditor'
import {canScroll, usePageKeys, useTakeKeys} from './pageKeys'

const STAGE = '[role=application]'   // the editor's slide surface

/** Scrolls the list of slides so that `now` shows, with half of the next one. */
function follow(now: HTMLElement) {
  const list = now.closest('aside')
  if (!list) return
  const slide = now.getBoundingClientRect(), view = list.getBoundingClientRect(), more = slide.height / 2
  if (slide.top - more < view.top) list.scrollTop += slide.top - more - view.top
  else if (slide.bottom + more > view.bottom) list.scrollTop += slide.bottom + more - view.bottom
}

/** A PowerPoint deck in BetterOffice's PPTX editor. Its default faces (and the
 *  Korean ones a slide needs) come from @betteroffice/fonts. */
export default function PptxPane({bytes, name, readOnly, place, onPlace, onEdit, onExport, onSaveKey, onFail}: OfficePaneProps) {
  const ready = useRef(false)
  // The slide in view, followed by a plugin that only reads (the editor's API can go to a slide, not say which).
  const slide = useRef(0)
  const goTo = useRef<((slide: number) => Promise<boolean>) | null>(null)
  const going = useRef(0)      // the slide asked for, until it shows (or there is none)
  const picked = useRef(false) // text or a shape is, and the arrows move that
  const plugins = useMemo(() => [definePptxPlugin({
    id: 'agentboard-place',
    createState: () => null,
    onEvent: context => {
      const at = context.snapshot.selection?.slide ?? context.snapshot.layout?.slide
      if (at) slide.current = at
      picked.current = !!context.snapshot.selection && context.snapshot.selection.target.kind !== 'slide'
    },
  })], [])
  useEffect(() => () => onPlace(null), [onPlace])
  // The arrows change slides: always while reading, and while editing with nothing picked.
  const pane = useRef<HTMLDivElement>(null)
  const stage = () => pane.current?.querySelector<HTMLElement>(STAGE)
  const takeKeys = useTakeKeys(pane, () => (stage() || pane.current)?.focus({preventScroll: true}))
  usePageKeys(pane, (by, upright) => {
    const now = going.current || slide.current
    if (!goTo.current || !now || !readOnly && picked.current || canScroll(stage(), by, upright)) return false
    const to = now + by
    // From a slide clicked in the list: its focus ring would stay behind on that one.
    if (document.activeElement?.matches('[data-slide-id]')) stage()?.focus({preventScroll: true})
    if (to < 1) return true
    going.current = to
    void goTo.current(to).then(shown => { if (shown) slide.current = to }, () => {}).then(() => { if (going.current === to) going.current = 0 })
    return true
  }, {first: true, own: STAGE})
  // The editor marks the slide in view in its list and leaves the list where it was. Only a
  // change of slide moves it, so a reader who scrolled the list keeps their place.
  useEffect(() => {
    let last = ''
    const look = () => {
      const now = pane.current?.querySelector<HTMLElement>('button[data-slide-id][aria-current]')
      if (!now || now.dataset.slideId === last) return
      last = now.dataset.slideId!
      follow(now)
    }
    const watch = new MutationObserver(look)
    watch.observe(pane.current!, {subtree: true, childList: true, attributes: true, attributeFilter: ['aria-current']})
    look()
    return () => watch.disconnect()
  }, [])
  return <div ref={pane} tabIndex={-1} className="pptx-pane"><PptxEditor file={bytes} fileName={name} fonts={[]} readOnly={readOnly} i18n={ko} downloadOnSave={false} className="office-editor"
    initialSlide={place && 'slide' in place ? place.slide : undefined} plugins={plugins}
    onSaveRequest={() => { onSaveKey(); return false }}
    onDocumentChange={() => { if (ready.current && !readOnly) onEdit() }}
    onReady={api => {
      ready.current = true
      onPlace(() => slide.current ? {slide: slide.current} : null)
      onExport({bytes: () => api.save()})
      goTo.current = n => api.goToSlide(n)
      takeKeys()
      return () => { goTo.current = null; onExport(null) }
    }}
    onError={error => {
      if (!ready.current) onFail(error.message)
      else useToasts.getState().push(`파워포인트 편집기: ${error.message}`)
    }}/></div>
}
