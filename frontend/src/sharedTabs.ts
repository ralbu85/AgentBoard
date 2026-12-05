import type { ViewerTab } from './store'

/** A tab as every device opens it: where it points, never what it holds.
 *  Terminal entries only place a session's tab; it opens with its session. */
export interface SharedTab {
  id: string
  type: ViewerTab['type']
  path?: string
  name?: string
  lang?: string
  content?: string
  browser?: { history: string[]; index: number }
}
export interface SharedSelection { key: string; id: string; revision: number; device?: string }
export interface SharedView {
  revision: number; visibility: Record<string, boolean>; orders: Record<string, string[]>
  tabs?: Record<string, SharedTab[]>; selected?: Record<string, string>; last?: SharedSelection
  workspaces?: { folders: string[]; order: string[]; hidden: string[]; baseline?: Record<string, number> }
}

/** Diffs and captured logs are made on one device from live state; they stay there. */
export const isShared = (tab: ViewerTab) => tab.type !== 'terminal' && tab.type !== 'diff' && !tab.id.startsWith('log:') && (tab.type === 'browser' || tab.path.startsWith('/'))
/** Text read from disk when a device opens the tab; a PDF, image or page needs no read. */
export const readsFile = (tab: Pick<ViewerTab, 'type' | 'path'>) =>
  (tab.type === 'code' || tab.type === 'markdown' || tab.type === 'latex' || tab.type === 'notebook') && tab.path.startsWith('/')

export function sharedTab(tab: ViewerTab): SharedTab | null {
  if (!isShared(tab) || tab.id.length > 4096 || tab.path.length > 4096) return null
  const entry: SharedTab = { id: tab.id, type: tab.type, path: tab.path, name: tab.name.slice(0, 512), lang: tab.lang.slice(0, 64) }
  // A PDF's or image's address, without the reload marker one device added.
  if (tab.type === 'pdf' || tab.type === 'image') entry.content = tab.content.split('&_t=')[0].slice(0, 8192)
  if (tab.browser) {
    if (tab.browser.history.some(url => url.length > 8192)) return null
    const history = tab.browser.history.slice(-50), drop = tab.browser.history.length - history.length
    entry.browser = { history, index: Math.max(-1, Math.min(history.length - 1, tab.browser.index - drop)) }
  }
  return entry
}

export function tabFromShared(entry: SharedTab): ViewerTab {
  const path = entry.path || entry.id
  const tab: ViewerTab = {
    id: entry.id, path, name: entry.name || path.split('/').pop() || path, type: entry.type, lang: entry.lang || '', content: entry.content || '',
    ...(entry.browser ? { browser: entry.browser } : {}),
  }
  return readsFile(tab) ? { ...tab, pending: true } : tab
}

const sameBrowser = (a?: ViewerTab['browser'], b?: ViewerTab['browser']) =>
  a === b || (!!a && !!b && a.index === b.index && a.history.length === b.history.length && a.history.every((url, i) => url === b.history[i]))

/** This device's tabs after another device opened, closed, moved or navigated
 *  some. The shared list decides which shared tabs are open and their order;
 *  a tab still being edited here stays until it is saved (`closing`). Terminal
 *  and device-only tabs keep their place among the rest. */
export function mergeShared(local: ViewerTab[], shared: SharedTab[]) {
  const used = new Set<string>(), added: ViewerTab[] = [], closing: ViewerTab[] = []
  const placed: ViewerTab[] = []
  for (const entry of shared) {
    const mine = local.find(t => t.id === entry.id && !used.has(t.id))
    if (entry.type === 'terminal') {
      if (mine) { placed.push(mine); used.add(mine.id) }
      continue
    }
    if (mine) {
      used.add(mine.id)
      const update = entry.type === 'browser' && (!sameBrowser(mine.browser, entry.browser) || (entry.name && entry.name !== mine.name))
      placed.push(update ? { ...mine, name: entry.name || mine.name, browser: entry.browser } : mine)
      continue
    }
    const tab = tabFromShared(entry)
    placed.push(tab); added.push(tab); used.add(tab.id)
  }
  // Every other tab stays right after the tab it followed here.
  const tabs = [...placed]
  let after = -1
  for (const tab of local) {
    if (used.has(tab.id)) { after = tabs.findIndex(t => t.id === tab.id); continue }
    if (isShared(tab)) {
      if (!tab.dirty) continue
      closing.push(tab)
    }
    tabs.splice(++after, 0, tab)
  }
  const unchanged = tabs.length === local.length && tabs.every((t, i) => t === local[i])
  return { tabs: unchanged ? local : tabs, added, closing }
}
