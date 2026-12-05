import { describe, expect, it } from 'vitest'
import { mergeShared, sharedTab, type SharedTab } from './sharedTabs'
import type { ViewerTab } from './store'

const file = (id: string, extra: Partial<ViewerTab> = {}): ViewerTab => ({ id, path: id, name: id.split('/').pop()!, type: 'code', lang: '', content: `text of ${id}`, version: 'v1', ...extra })
const terminal = (n: string): ViewerTab => ({ id: `terminal:${n}`, path: `terminal:${n}`, name: n, type: 'terminal', lang: '', content: '', sessionId: n })
const entry = (tab: ViewerTab) => sharedTab(tab) as SharedTab

describe('sharing a tab', () => {
  it('shares where a tab points, never its text, and keeps device-only tabs here', () => {
    expect(sharedTab(file('/p/a.py', { dirty: true, content: 'unsaved' }))).toEqual({ id: '/p/a.py', type: 'code', path: '/p/a.py', name: 'a.py', lang: '' })
    expect(sharedTab(file('/p/a.pdf', { type: 'pdf', content: '/api/file-raw?path=%2Fp%2Fa.pdf&_t=99' }))?.content).toBe('/api/file-raw?path=%2Fp%2Fa.pdf')
    expect(sharedTab(terminal('1'))).toBeNull()
    expect(sharedTab(file('diff:/p', { type: 'diff' }))).toBeNull()
    expect(sharedTab(file('log:1', { path: 'log:1' }))).toBeNull()
  })
})

describe('tabs another device changed', () => {
  const a = file('/p/a.py'), b = file('/p/b.md', { type: 'markdown' })
  it('opens what was opened elsewhere, reading text files from disk', () => {
    const page: ViewerTab = { id: 'browser:1', path: 'browser:1', name: 'example.com', type: 'browser', lang: '', content: '', browser: { history: ['https://example.com/'], index: 0 } }
    const pdf = file('/p/c.pdf', { type: 'pdf', content: '/api/file-raw?path=%2Fp%2Fc.pdf' })
    const { tabs, added } = mergeShared([a], [entry(a), entry(b), entry(page), entry(pdf)])
    expect(tabs.map(t => t.id)).toEqual(['/p/a.py', '/p/b.md', 'browser:1', '/p/c.pdf'])
    expect(tabs[0]).toBe(a)
    expect(added.map(t => [t.id, !!t.pending])).toEqual([['/p/b.md', true], ['browser:1', false], ['/p/c.pdf', false]])
    expect(tabs[3].content).toBe('/api/file-raw?path=%2Fp%2Fc.pdf')
  })
  it('closes what was closed elsewhere, except a tab still being edited here', () => {
    const editing = file('/p/c.py', { dirty: true })
    const { tabs, closing } = mergeShared([a, b, editing], [entry(b)])
    expect(tabs.map(t => t.id)).toEqual(['/p/b.md', '/p/c.py'])
    expect(closing).toEqual([editing])
  })
  it('follows the shared order; terminal and device-only tabs stay after the tab they followed', () => {
    const diff = file('diff:/p', { type: 'diff', path: '/p' })
    const local = [terminal('1'), a, diff, terminal('2'), b]
    expect(mergeShared(local, [entry(a), entry(b)]).tabs).toBe(local)
    const moved = mergeShared(local, [entry(b), entry(a)]).tabs.map(t => t.id)
    expect(moved).toEqual(['terminal:1', '/p/b.md', '/p/a.py', 'diff:/p', 'terminal:2'])
    // A placed terminal moves with the shared order.
    expect(mergeShared(local, [entry(b), { id: 'terminal:2', type: 'terminal' }, entry(a)]).tabs.map(t => t.id))
      .toEqual(['terminal:1', '/p/b.md', 'terminal:2', '/p/a.py', 'diff:/p'])
    expect(mergeShared(local, [{ id: 'terminal:2', type: 'terminal' }, entry(b), entry(a)]).tabs.map(t => t.id))
      .toEqual(['terminal:1', 'terminal:2', '/p/b.md', '/p/a.py', 'diff:/p'])
  })
  it('follows a page navigated on another device', () => {
    const page: ViewerTab = { id: 'browser:1', path: 'browser:1', name: 'a.test', type: 'browser', lang: '', content: '', browser: { history: ['https://a.test/'], index: 0 } }
    const moved = { ...entry(page), name: 'b.test', browser: { history: ['https://a.test/', 'https://b.test/'], index: 1 } }
    expect(mergeShared([page], [moved]).tabs[0]).toMatchObject({ name: 'b.test', browser: { index: 1 } })
    expect(mergeShared([page], [entry(page)]).tabs[0]).toBe(page)
  })
})
