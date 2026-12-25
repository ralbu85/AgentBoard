import {useRef, useState, type ButtonHTMLAttributes} from 'react'
import {WorkbenchIcon, type IconName} from '../WorkbenchIcon'

/** The pieces every file's toolbar is made of, so a PDF, an image, a document
 *  and a LaTeX source zoom and page the same way and look the same. */

export const IconTool = ({icon, label, className = '', ...props}: {icon: IconName; label: string} & ButtonHTMLAttributes<HTMLButtonElement>) =>
  <button type="button" className={`doc-tool icon ${className}`} aria-label={label} title={label} {...props}><WorkbenchIcon name={icon}/></button>

export function ZoomControl({zoom, onOut, onIn, onReset, resetTitle = '100%로'}: {
  zoom: number; onOut: () => void; onIn: () => void; onReset: () => void; resetTitle?: string
}) {
  return <span className="doc-group" role="group" aria-label="확대">
    <IconTool icon="minus" label="축소" onClick={onOut}/>
    <button type="button" className="doc-tool doc-zoom" onClick={onReset} title={resetTitle}>{Math.round(zoom * 100)}%</button>
    <IconTool icon="plus" label="확대" onClick={onIn}/>
  </span>
}

/** ‹ [page] / count ›: the page can be typed (Enter goes there, Esc leaves it). */
export function PageControl({page, count, onGo}: {page: number; count: number; onGo: (page: number) => void}) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  return <span className="doc-group" role="group" aria-label="페이지">
    <IconTool icon="chevron-left" label="이전 페이지" title="이전 페이지 (←)" disabled={page <= 1} onClick={() => onGo(page - 1)}/>
    <input className="doc-page-input" inputMode="numeric" aria-label={`페이지 (전체 ${count})`} value={draft ?? String(page)}
      style={{width: `${String(count).length + 1.6}ch`}}
      onFocus={e => e.currentTarget.select()}
      onChange={e => setDraft(e.target.value.replace(/\D/g, ''))}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur() }
      }}
      onBlur={() => {
        if (draft && !cancelled.current) onGo(Number(draft))
        cancelled.current = false; setDraft(null)
      }}/>
    <span className="doc-page-count">/ {count}</span>
    <IconTool icon="chevron-right" label="다음 페이지" title="다음 페이지 (→)" disabled={page >= count} onClick={() => onGo(page + 1)}/>
  </span>
}
