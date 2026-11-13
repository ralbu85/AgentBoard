import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn())
vi.mock('../../ws', () => ({ send, notifyActive: vi.fn() }))

import * as TM from './TerminalManager'

const made: string[] = []
function display(id: string, width: number, wrap?: (container: HTMLElement) => void) {
  made.push(id)
  const inst = TM.create(id)
  inst.opened = true
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientWidth', { value: width, configurable: true })
  Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true })
  ;(inst.term as any)._core._renderService = { dimensions: { css: { cell: { width: 8, height: 15 } } } }
  container.append(inst.el)
  document.body.append(container)
  wrap?.(container)
  return { inst, container }
}
const lastSharedReport = () => send.mock.calls.map(([m]) => m).filter(m => m.type === 'desktop-width').pop()

beforeEach(() => { send.mockClear(); TM.refreshViewports(); send.mockClear() })
afterEach(() => {
  for (const id of made.splice(0)) TM.destroy(id)
  document.body.replaceChildren()
})

it('reports a full-width pane as the width every session shares', () => {
  const { inst } = display('full', 1344)
  TM.writeSnapshot(inst.id, 'x', 168, 40, true, 1, true)
  expect(lastSharedReport()).toMatchObject({ cols: 168 })
})

it('keeps the full width when the pane is only narrow because of a split', () => {
  const { inst } = display('split', 808, container => {
    const main = document.createElement('main')
    main.className = 'main-area'
    Object.defineProperty(main, 'clientWidth', { value: 1344, configurable: true })
    const split = document.createElement('div')
    split.className = 'workbench-split'
    main.append(split)
    split.append(container)
    document.body.append(main)
  })
  TM.writeSnapshot(inst.id, 'x', 101, 40, true, 1, true)
  expect(lastSharedReport()).toMatchObject({ cols: 168 })
})

it('claims only for a window with recent input', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 60000)
  try {
    const { inst } = display('forgotten', 1344)
    TM.writeSnapshot(inst.id, 'x', 168, 40, true, 1, true)
    expect(lastSharedReport()).toMatchObject({ claim: false })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    expect(lastSharedReport()).toMatchObject({ claim: true })
  } finally { clock.mockRestore() }
})

// A box table as Claude Code draws it, `width` columns wide, and a long line of prose.
function table(width: number) {
  const inner = width - 4, a = 12, b = inner - a - 3
  const cell = (text: string, size: number) => ' ' + text + ' '.repeat(size - text.length - 1)
  return [
    '┌' + '─'.repeat(a) + '┬' + '─'.repeat(b) + '┐',
    '│' + cell('name', a) + '│' + cell('what it does', b) + '│',
    '├' + '─'.repeat(a) + '┼' + '─'.repeat(b) + '┤',
    '│' + cell('reflow', a) + '│' + cell('words '.repeat(Math.floor((b - 2) / 6)).trim(), b) + '│',
    '└' + '─'.repeat(a) + '┴' + '─'.repeat(b) + '┘',
  ].map(line => '  ' + line)
}
const prose = 'lorem ipsum '.repeat(13).trim()
const screen = (extra: string[]) => [...table(160), prose, ...extra, ...Array(40 - 6 - extra.length).fill('')].join('\r\n')
const flushed = (inst: ReturnType<typeof TM.create>) => new Promise<void>(res => inst.term.write('', () => res()))
const buffer = (inst: ReturnType<typeof TM.create>) => {
  const b = inst.term.buffer.active, out: string[] = []
  for (let i = 0; i < b.length; i++) out.push(b.getLine(i)!.translateToString(true))
  while (out.length && !out[out.length - 1]) out.pop()
  return out
}

it('never asks a running session for another width', () => {
  vi.useFakeTimers()
  try {
    for (const [id, width] of [['jiggle', 1280], ['narrow', 800], ['wide', 2000]] as const) {
      const { inst } = display(id, width)
      TM.writeSnapshot(inst.id, 'x', 168, 40, true, 1, true)
    }
    vi.advanceTimersByTime(400)
    // Viewports only register a viewer; the server never resizes for them.
    expect(send.mock.calls.map(([m]) => m).filter(m => m.type === 'viewport').map(m => m.cols).sort()).toEqual([100, 160, 240])
  } finally { vi.useRealTimers() }
})

it('scales a session within 10% of the pane, and re-wraps it to a narrower pane with its tables whole', async () => {
  const { inst: near } = display('near', 1280)   // 160 columns for a 168-column session
  TM.writeSnapshot(near.id, screen([]), 168, 40, true, 1, true)
  await flushed(near)
  expect(near.term.cols).toBe(168)

  const { inst, container } = display('pane', 800)   // 100 columns
  TM.writeSnapshot(inst.id, screen([]), 168, 40, true, 1, true)
  await flushed(inst)
  expect(inst.term.cols).toBe(100)
  const lines = buffer(inst)
  const rows = lines.filter(line => /^ *[┌│├└]/.test(line))
  expect(rows.length).toBeGreaterThanOrEqual(5)
  expect(new Set(rows.map(line => line.length)).size).toBe(1)          // every table row the same width
  expect(rows.every(line => line.length <= 100 && /[┐│┤┘]$/.test(line))).toBe(true)
  expect(lines.join(' ').replace(/\s+/g, ' ')).toContain(prose)          // the prose is all there, wrapped

  // Widened past the session's width: the source grid again.
  Object.defineProperty(container, 'clientWidth', { value: 1400, configurable: true })
  TM.refit(inst.id)
  await flushed(inst)
  expect(inst.term.cols).toBe(168)
  expect(buffer(inst)).toContain(table(160)[0])   // the table as it was drawn
})

it('writes only what changed on a narrow pane, and ends where a full redraw would', async () => {
  const { inst } = display('live', 800)
  TM.writeSnapshot(inst.id, screen(['> typing']), 168, 40, true, 1, true)
  await flushed(inst)
  const writes: string[] = []
  const write = inst.term.write.bind(inst.term)
  inst.term.write = ((data: string, cb?: () => void) => { writes.push(data); write(data, cb) }) as typeof inst.term.write
  for (const extra of [['> typing more'], ['> typing more', 'a second line', 'and a third'], ['● done']]) TM.writeScreen(inst.id, screen(extra), 168, 40, true, 1, true)
  await flushed(inst)
  expect(writes.every(data => !data.includes('\x1b[3J'))).toBe(true)     // no full rewrite for a change at the bottom
  const { inst: fresh } = display('fresh', 800)
  TM.writeSnapshot(fresh.id, screen(['● done']), 168, 40, true, 1, true)
  await flushed(fresh)
  expect(buffer(inst)).toEqual(buffer(fresh))
})
