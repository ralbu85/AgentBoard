import {useEffect, useMemo, useRef} from 'react'
import {defineXlsxPlugin, XlsxEditor, type XlsxPluginContext} from '@betteroffice/xlsx-react'
import ko from '@betteroffice/xlsx-i18n/ko'
import {useToasts} from '../../toasts'
import type {OfficePaneProps, OfficePlace} from './OfficeEditor'

type SheetPlace = Extract<OfficePlace, {sheet: string}>

/** An Excel workbook in BetterOffice's XLSX editor: its grid, formulas and charts. */
export default function XlsxPane({bytes, name, readOnly, place, onPlace, onEdit, onExport, onSaveKey, onFail}: OfficePaneProps) {
  const ready = useRef(false)
  // The sheet and selection in view, followed by a plugin that only reads; a new version
  // opens on them again (the sheet by name, else by position).
  const here = useRef<SheetPlace | null>(null)
  const restore = useRef(place && 'sheet' in place ? place : null)
  const plugins = useMemo(() => {
    const names = new Map<string, string>()   // sheet id → name, as the workbook opened
    let tries = 0, busy = false
    const goBack = async (context: XlsxPluginContext<null>, want: SheetPlace) => {
      const catalog = await context.read.readCells({ranges: []})
      if (!catalog.ok) return false
      const sheet = catalog.sheets.find(s => s.name === want.sheet) ?? catalog.sheets[want.sheetIndex]
      if (!sheet) return true
      const options = {expectVersion: context.snapshot.version}
      const res = want.cells ? await context.navigation.selectCells({sheetId: sheet.sheetId, selection: want.cells}, options)
        : await context.navigation.scrollToCell({sheetId: sheet.sheetId, row: 0, col: 0}, options)
      // Before the grid is painted, or while the workbook moves on, try again with the next event.
      return res.ok || !('failure' in res) || !['layout-unavailable', 'stale-version'].includes(res.failure.code)
    }
    return [defineXlsxPlugin<null>({
      id: 'agentboard-place',
      createState: () => null,
      onEvent: async (context, event) => {
        if (event.type === 'load') {
          const catalog = await context.read.readCells({ranges: []})
          if (catalog.ok) for (const s of catalog.sheets) names.set(s.sheetId, s.name)
        }
        const want = restore.current
        if (want && (event.type === 'load' || event.type === 'layout-change')) {
          if (busy) return
          busy = true
          try {
            if (await goBack(context, want) || ++tries >= 5) restore.current = null
          } catch {
            restore.current = null
          } finally {
            busy = false
          }
          return
        }
        if (want) return
        const at = context.snapshot.selection
        if (at) here.current = {sheet: names.get(at.sheetId) ?? '', sheetIndex: at.sheetIndex, cells: at.cells}
      },
    })]
  }, [])
  useEffect(() => () => onPlace(null), [onPlace])
  return <XlsxEditor file={bytes} fileName={name} readOnly={readOnly} i18n={ko} downloadOnSave={false} className="office-editor"
    plugins={plugins}
    onSaveRequest={() => { onSaveKey(); return false }}
    onChange={() => { if (ready.current && !readOnly) onEdit() }}
    onReady={api => {
      ready.current = true
      // Until the last place is back, it is still where the reader is.
      onPlace(() => restore.current ?? here.current)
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
