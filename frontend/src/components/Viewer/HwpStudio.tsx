import {useEffect, useRef, useState} from 'react'
import {createEditor, type RhwpEditor} from '@rhwp/editor'
import type {DocumentFile} from './documentFile'

/** A Hangul document's 편집: rhwp-studio, rhwp's own editor (the one IeumOffice
 *  embeds), served from this app (`/rhwp-studio/`, built by
 *  scripts/build-rhwp-studio.mjs) in an iframe driven through @rhwp/editor.
 *  Its menus and toolbars are its own; the file's lifecycle is the tab's
 *  (`chrome=embed` leaves out its open and save), so its edits reach the file
 *  through `useDocumentFile`. Same origin, so the page's keys and its engine's
 *  cached bytes (rhwpWasm) are shared, and a new version of the file (an
 *  agent's write) goes into the same editor where the reader was: a new
 *  iframe takes seconds and opens on page 1. */

const STUDIO = '/rhwp-studio/index.html'
const SETTINGS = 'rhwp-settings'
const POLL = 3000   // how often the editor is asked, without input, whether the document changed

let studioThere: Promise<boolean> | null = null
const studioInstalled = () => studioThere ||= fetch(STUDIO, {credentials: 'include'}).then(r => r.ok, () => false)

/** The studio's look, set once: dark like the app, its flat skin, no first-run skin picker. */
function seedSettings() {
  try {
    if (localStorage.getItem(SETTINGS)) return
    localStorage.setItem(SETTINGS, JSON.stringify({theme: {mode: 'dark', skin: 'flat', skinChosen: true}}))
  } catch { /* private mode */ }
}

export default function HwpStudio({doc, name}: {doc: DocumentFile; name: string}) {
  const host = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | {error: string}>('loading')
  const bytes = doc.file?.bytes
  const {edited, setExport, save} = doc
  const saveRef = useRef(save)
  saveRef.current = save
  const bytesRef = useRef(bytes)
  bytesRef.current = bytes
  // Puts a version of the file into the open editor (null until it is open).
  const swap = useRef<((next: Uint8Array) => void) | null>(null)
  const hasFile = !!bytes

  useEffect(() => {
    const el = host.current
    const first = bytesRef.current
    if (!el || !first) return
    // `reported`: the unsaved changes since the last write were already passed on
    let alive = true, editor: RhwpEditor | null = null, poll = 0, hint = 0, reported = false
    const format = /\.hwpx$/i.test(name) ? 'hwpx' : 'hwp'
    let offKeys = () => {}
    setPhase('loading')
    void (async () => {
      try {
        if (!(await studioInstalled())) throw new Error('한글 편집기가 이 서버에 설치되지 않았습니다. 배포할 때 함께 빌드됩니다.')
        seedSettings()
        editor = await createEditor(el, {studioUrl: `${STUDIO}?chrome=embed&lang=ko`})
        if (!alive) { editor.destroy(); return }
        await editor.loadFile(first.slice(), name, {skipUnsavedGuard: true})
        if (!alive) return
        const ed = editor
        // One version at a time, back at the scroll position it replaced (the studio opens a file at the top).
        let shown = first, loading = Promise.resolve()
        swap.current = next => {
          loading = loading.then(async () => {
            if (!alive || next === shown) return
            const view = ed.element.contentDocument?.getElementById('scroll-container')
            const top = view?.scrollTop ?? 0, left = view?.scrollLeft ?? 0
            await ed.loadFile(next.slice(), name, {skipUnsavedGuard: true})
            shown = next
            reported = false
            const put = () => { if (view) { view.scrollTop = top; view.scrollLeft = left } }
            put()
            requestAnimationFrame(put)
          }).catch(e => {
            if (alive) setPhase({error: e instanceof Error ? e.message : '한글 편집기가 새 파일을 열지 못했습니다.'})
          })
        }
        setExport({
          bytes: async () => {
            const protection = await ed.getSaveProtectionState().catch(() => null)
            if (protection?.requiresPasswordForSave) throw new Error('암호가 걸린 문서라 여기서는 저장하지 않습니다. 한글에서 고쳐 주세요.')
            if (format === 'hwpx') return ed.exportHwpx()
            // An .hwp is written only if the engine reads back what it made, page for page.
            const check = await ed.exportHwpVerify()
            if (check.recovered || check.pageCountAfter !== check.pageCountBefore) {
              throw new Error(`엔진이 만든 파일을 다시 읽으니 쪽 수가 달라(${check.pageCountBefore}→${check.pageCountAfter}) 저장하지 않았습니다.`)
            }
            return ed.exportHwp()
          },
          saved: () => { reported = false; void ed.notifySaved(name).catch(() => {}) },
        })
        // Whether the document has unsaved changes, asked after each input (so autosave waits
        // for the typing to stop) and now and then for what came another way. Not
        // getDocumentState: it exports the whole document for a hash on every call.
        const check = async (typed: boolean) => {
          try {
            if ((await ed.commands.context()).isDirty !== true || (!typed && reported)) return
            reported = true
            edited()
          } catch { /* the editor is busy or going away */ }
        }
        poll = window.setInterval(() => void check(false), POLL)
        const frame = ed.element.contentWindow
        const onInput = () => { window.clearTimeout(hint); hint = window.setTimeout(() => void check(true), 200) }
        // The studio leaves Ctrl+S to its host in embed mode.
        const onKey = (e: KeyboardEvent) => {
          if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.key === 'ㄴ')) {
            e.preventDefault()
            e.stopPropagation()
            void saveRef.current()
          }
        }
        const inputs = ['keyup', 'pointerup', 'paste', 'cut', 'drop', 'compositionend'] as const
        frame?.addEventListener('keydown', onKey, true)
        for (const type of inputs) frame?.addEventListener(type, onInput, true)
        offKeys = () => {
          frame?.removeEventListener('keydown', onKey, true)
          for (const type of inputs) frame?.removeEventListener(type, onInput, true)
        }
        setPhase('ready')
        // A version that came while the editor opened.
        if (bytesRef.current) swap.current?.(bytesRef.current)
      } catch (e) {
        if (alive) setPhase({error: e instanceof Error ? e.message : '한글 편집기를 열지 못했습니다.'})
      }
    })()
    return () => {
      alive = false
      swap.current = null
      window.clearInterval(poll)
      window.clearTimeout(hint)
      offKeys()
      setExport(null)
      editor?.destroy()
    }
  }, [hasFile, name, edited, setExport])

  useEffect(() => { if (bytes) swap.current?.(bytes) }, [bytes])

  return <div className="hwp-studio">
    <div ref={host} className="hwp-studio-frame" hidden={typeof phase === 'object'}/>
    {phase === 'loading' && <div className="viewer-empty hwp-studio-wait">한글 편집기를 여는 중…</div>}
    {typeof phase === 'object' && <div className="viewer-empty">{phase.error}</div>}
  </div>
}
