/** Documents whose unsaved work lives in their editor, not in the store
 *  (Hangul, Word, Excel and PowerPoint tabs): each open one registers how to
 *  save it now and whether it has anything to save, so a closing tab, a pane
 *  dropping a kept editor and a reload for a new build finish its last edit
 *  first, as text tabs do. */

export interface Flushed { ok: boolean; error?: string }
interface Entry { dirty: () => boolean; flush: () => Promise<Flushed> }

const open = new Map<string, Entry>()   // by tab id

export function registerDocument(id: string, entry: Entry) {
  open.set(id, entry)
  return () => { if (open.get(id) === entry) open.delete(id) }
}

export const documentDirty = (id: string) => !!open.get(id)?.dirty()

/** Save the tab's document now; null when it has nothing unsaved. */
export function flushDocument(id: string): Promise<Flushed> | null {
  const entry = open.get(id)
  return entry?.dirty() ? entry.flush() : null
}

/** Save every open document with unsaved work. */
export const flushAllDocuments = () => Promise.all([...open.keys()].map(id => flushDocument(id)).filter(Boolean))
