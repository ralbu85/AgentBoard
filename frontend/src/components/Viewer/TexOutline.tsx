import {useDeferredValue, useEffect, useMemo, useRef, useState} from 'react'
import {readPref, writePref} from './docSync'
import {markdownOutline, texOutline, type OutlineItem, type OutlineKind} from './texOutline'

const FLOATS_PREF = 'agentboard.tex.outline.floats'
const KIND_LABEL: Partial<Record<OutlineKind, string>> = {figure: '그림', table: '표', input: '파일'}

/** A LaTeX or Markdown document's outline beside it. A click puts that heading
 *  at the top of the view (an \input opens its file); the section in view is marked. */
export function TexOutline({content, topLine, onJump, onOpen, markdown = false}: {
  content: string
  markdown?: boolean                  // a Markdown or Quarto document: its # headings
  topLine: number                     // the source's line at the top of the view
  onJump: (item: OutlineItem) => void
  onOpen: (file: string) => void      // the name an \input or \include reads
}) {
  const text = useDeferredValue(content)
  const items = useMemo(() => markdown ? markdownOutline(text) : texOutline(text), [text, markdown])
  const [floats, setFloats] = useState(() => readPref(FLOATS_PREF) === '1')
  const shown = floats ? items : items.filter(i => i.kind !== 'figure' && i.kind !== 'table')
  let current = -1
  for (let k = 0; k < shown.length && shown[k].line <= topLine; k++) current = k
  const currentRow = useRef<HTMLLIElement>(null)
  useEffect(() => { currentRow.current?.scrollIntoView({block: 'nearest'}) }, [current])

  return <nav className="tex-outline" aria-label="목차">
    <div className="tex-outline-head">
      <span>목차</span>
      {!markdown && <button className="tex-outline-floats" aria-pressed={floats} title="그림과 표도 캡션으로 보여 줍니다"
        onClick={() => { setFloats(!floats); writePref(FLOATS_PREF, floats ? '0' : '1') }}>그림·표</button>}
    </div>
    {!shown.length ? <p className="tex-outline-empty">{markdown ? '이 문서에는 # 제목이 없습니다.' : '이 파일에는 \\section 같은 제목이 없습니다.'}</p> : <ol>
      {shown.map((item, k) => <li key={item.from} ref={k === current ? currentRow : undefined}>
        <button className={`tex-outline-item kind-${item.kind}${k === current ? ' current' : ''}`} style={{paddingLeft: 10 + item.depth * 12}}
          aria-current={k === current ? 'location' : undefined} title={`${item.line}째 줄${item.kind === 'input' ? ' · 이 파일을 엽니다' : ''}`}
          onClick={() => item.file ? onOpen(item.file) : onJump(item)}>
          {KIND_LABEL[item.kind] && <span className="tex-outline-kind">{KIND_LABEL[item.kind]}</span>}
          <span className="tex-outline-title">{item.title}</span>
        </button>
      </li>)}
    </ol>}
  </nav>
}
