/** The conversations read on this page, kept so that turning to a session shows
 *  its conversation at once and only what was added since is fetched. Every
 *  turn used to start empty and wait for the whole page again: a round trip or
 *  more on a link where one takes a quarter of a second. */
export interface Entry {id:string;kind:'message'|'note'|'tool'|'result'|'command'|'output'|'notice'|'compact';role?:'user'|'assistant';text?:string;name?:string;summary?:string;file?:string;tool?:string;error?:boolean;timestamp:string}
export interface Choice {key:string;provider:string;id:string;timestamp:string}
export interface Page {available:boolean;source?:string;binding?:string;provider?:string;entries:Entry[];choices:Choice[];before:number|null;end?:number|null;reset?:boolean;reason?:string;limited?:boolean}

const KEPT = 30, LONG = 400, SHORT = 200   // conversations; entries past which one is kept cut, and to how many
const pages = new Map<string, Page>(), coming = new Map<string, Promise<void>>()
const recordOf = (entry: Entry) => entry.id.split(':')[0]

/** The latest part of a page that earlier messages were added to: what is cut can be asked for again. */
export function latestPart(page: Page): Page {
  if (page.entries.length <= LONG) return page
  let first = page.entries.length - SHORT
  while (first < page.entries.length && recordOf(page.entries[first]) === recordOf(page.entries[first - 1])) first++   // never half a record
  return first < page.entries.length ? {...page, entries: page.entries.slice(first), before: Number(recordOf(page.entries[first]))} : page
}
export const keptPage = (id: string) => pages.get(id)
export function keepPage(id: string, page: Page) {
  pages.delete(id)
  if (!page.available || page.end == null) return
  pages.set(id, latestPart(page))
  if (pages.size > KEPT) pages.delete(pages.keys().next().value!)
}
export const forgetPages = () => { pages.clear(); coming.clear() }

/** A page asked for before it was turned to, still on its way. */
export const pageComing = (id: string) => coming.get(id)
/** Fetch a session's conversation before it is turned to. */
export function readPageAhead(id: string): Promise<void> {
  const already = coming.get(id)
  if (already) return already
  if (pages.has(id)) return Promise.resolve()
  const read = fetch(`/api/conversations/${encodeURIComponent(id)}`, {credentials: 'include', cache: 'no-store'})
    .then(async response => { if (response.ok) keepPage(id, await response.json()) })
    .catch(() => { /* It is asked for again when it is turned to. */ })
    .finally(() => { coming.delete(id) })
  coming.set(id, read)
  return read
}
/** The other conversations of a workspace, one at a time once it is quiet. */
export async function readPagesAhead(ids: string[]) {
  for (const id of ids.slice(0, 8)) {
    if (document.hidden) return
    await readPageAhead(id)
  }
}
