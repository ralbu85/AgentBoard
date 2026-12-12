import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {Output, ansiRuns, foldStream, lastLines, MAX_LINES, type NbOutput} from './NotebookOutput'

describe('stream text', () => {
  it('folds carriage returns and backspaces as the server does', () => {
    expect(foldStream('10%\r20%\r30%\ndone')).toBe('30%\ndone')
    expect(foldStream('long line\rab')).toBe('abng line')
    expect(foldStream('a\r\nb')).toBe('a\nb')
    expect(foldStream('abc\b\bX')).toBe('aX')
    expect(foldStream('[==  ]\r')).toBe('[==  ]')
  })
  it('drops every escape sequence and keeps colours as runs', () => {
    expect(ansiRuns('plain')).toEqual([{text: 'plain', cls: ''}])
    expect(ansiRuns('a\x1b[K\x1b[2Ab\x1b]8;;https://x.test\x1b\\c').map(r => r.text).join('')).toBe('abc')
    expect(ansiRuns('\x1b[0;31mValueError\x1b[0m: bad \x1b[1;32mx\x1b[39m y')).toEqual([
      {text: 'ValueError', cls: 'nb-ansi-1'}, {text: ': bad ', cls: ''},
      {text: 'x', cls: 'nb-ansi-2 nb-ansi-bold'}, {text: ' y', cls: 'nb-ansi-bold'},
    ])
    expect(ansiRuns('\x1b[38;5;9mred\x1b[38;5;200mother').map(r => r.cls)).toEqual(['nb-ansi-1', ''])
  })
  it('keeps the last lines of a long text', () => {
    expect(lastLines('a\nb\n')).toBeNull()
    const long = Array.from({length: MAX_LINES + 3}, (_, i) => `line ${i}`).join('\n') + '\n'
    const cut = lastLines(long)!
    expect(cut.hidden).toBe(3)
    expect(cut.text.startsWith('line 3\n')).toBe(true)
    expect(cut.text.split('\n')).toHaveLength(MAX_LINES + 1)
  })
})

let root: Root, host: HTMLDivElement
beforeEach(() => { ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const show = (out: NbOutput) => act(() => root.render(createElement(Output, {out})))

describe('outputs', () => {
  it('cuts a long log to its end until 전체 보기', () => {
    show({output_type: 'stream', name: 'stdout', text: Array.from({length: MAX_LINES + 10}, (_, i) => `step ${i}\n`).join('')})
    expect(host.querySelector('.nb-output-note')?.textContent).toContain('앞의 10줄은 생략했습니다.')
    expect(host.querySelector('pre')!.textContent!.startsWith('step 10\n')).toBe(true)
    act(() => host.querySelector<HTMLButtonElement>('.nb-output-more')!.click())
    expect(host.querySelector('.nb-output-note')).toBeNull()
    expect(host.querySelector('pre')!.textContent!.startsWith('step 0\n')).toBe(true)
  })
  it('colours a traceback', () => {
    show({output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['\x1b[0;31mValueError\x1b[0m: bad']})
    const pre = host.querySelector('pre.nb-error')!
    expect(pre.classList.contains('nb-ansi')).toBe(true)
    expect(pre.querySelector('.nb-ansi-1')?.textContent).toBe('ValueError')
    expect(pre.textContent).toBe('ValueError: bad')
  })
  it('keeps an output\'s styles inside its own shadow root', () => {
    const sheets = document.querySelectorAll('style').length
    show({output_type: 'display_data', data: {'text/html': '<style>body{background:red}</style><link rel="stylesheet" href="x.css"><table><tr><td>1</td></tr></table><script>alert(1)</script>'}})
    const shadow = host.querySelector('.nb-html')!.shadowRoot!
    expect(shadow.querySelector('td')?.textContent).toBe('1')
    expect([...shadow.querySelectorAll('style')].some(s => s.textContent!.includes('background:red'))).toBe(true)
    expect(shadow.querySelector('script, link')).toBeNull()
    expect(document.querySelectorAll('style').length).toBe(sheets)
    expect(host.querySelector('style')).toBeNull()
  })
  it('says what it cannot show: a chart drawn by script, a widget, an unknown kind', () => {
    show({output_type: 'display_data', data: {'application/vnd.plotly.v1+json': {}, 'text/html': '<div class="plotly-graph-div" style="height:525px"></div><script>Plotly.newPlot()</script>'}})
    expect(host.querySelector('.nb-html')).toBeNull()
    expect(host.querySelector('.nb-output-note')?.textContent).toContain('application/vnd.plotly.v1+json')
    show({output_type: 'display_data', data: {'application/vnd.jupyter.widget-view+json': {model_id: 'x'}, 'text/plain': 'IntSlider(value=3)'}})
    expect(host.querySelector('pre')?.textContent).toBe('IntSlider(value=3)')
    expect(host.querySelector('.nb-output-note')?.textContent).toContain('위젯')
    show({output_type: 'display_data', data: {'application/x-custom': 'data'}})
    expect(host.querySelector('.nb-output-note')?.textContent).toBe('여기서 표시할 수 없는 출력입니다 (application/x-custom).')
  })
})
