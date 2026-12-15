import {useMemo} from 'react'
import {create} from 'zustand'
import {diffItems, mergeOver, splitLines} from './merge3'

/** Where a file changed outside its tab (an agent's write, as a rule) since the
 *  reader last looked, so it can be checked where it is rather than reread. A
 *  tab keeps the text the reader had seen (`seen`) and the text it had when it
 *  noted that (`text`); the reader's own edits since are carried into `seen`, so
 *  the marks stay the outside changes. They add up over the writes that answer
 *  one request: a request sent to an agent in the tab's workspace since
 *  (`noteRequest`) starts them again from what the tab showed. Editing inside a
 *  change takes it as checked; 확인 takes them all. Kept per tab while the page lives. */

export interface Change {
  from: number    // [from, to): the changed lines in the tab's text; from = to where lines were only removed
  to: number
  was: string     // the lines they replaced ('' for lines only added)
  words: {from: number; to: number}[]     // in a rewritten line, the words that are new (in the tab's text)
  removed: {from: number; to: number}[]   // and the words that went (in `was`)
}

interface Seen { seen: string; text: string; asked: number }
const useSeen = create<Record<string, Seen>>(() => ({}))
const NONE: Change[] = []
const asked = new Map<string, number>()   // requests sent to agents from this page, per workspace
// Words compared inside a rewritten passage: a run of letters or digits, of spaces, or one other character.
const WORD = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu
const WORD_LIMIT = 4000   // a passage longer than this (characters) is marked by its lines only
export const WAS_FOLDED = 6   // what went shows folded past this many lines

/** The text the reader had seen, as of `now`: their own edits since `entry.text` carried in
 *  (where they edited an outside change, their version, which takes it as checked). */
function seenAt(entry: Seen, now: string) {
  if (entry.text === now) return entry.seen
  return mergeOver(entry.text, now, entry.seen) ?? now
}

/** A tab's key here: its workspace (the viewer's key), then its id. */
export const marksKey = (workspace: string, tabId: string) => `${workspace}\n${tabId}`
const workspaceOf = (key: string) => key.slice(0, Math.max(0, key.indexOf('\n')))

/** The reader asked an agent in `workspace` for something; how many times so far. */
export function noteRequest(workspace: string) { asked.set(workspace, requestsIn(workspace) + 1) }
export const requestsIn = (workspace: string) => asked.get(workspace) || 0

/** A version from disk replaces `before` with `after` in the tab. */
export function noteOutside(key: string, before: string, after: string) {
  if (before === after) return
  const entry = useSeen.getState()[key], round = requestsIn(workspaceOf(key))
  // A write answering a newer request than the marks': the reader had what the tab showed.
  const seen = entry && entry.asked === round ? seenAt(entry, before) : before
  if (seen === after) clearChanges(key)
  else useSeen.setState({[key]: {seen, text: after, asked: round}})
}

/** 확인: the reader has seen the tab as it is (a closed tab forgets too). */
export function clearChanges(key: string) {
  if (!useSeen.getState()[key]) return
  const rest = {...useSeen.getState()}
  delete rest[key]
  useSeen.setState(rest, true)
}

const changesIn = (entry: Seen | undefined, text: string) => {
  const seen = entry ? seenAt(entry, text) : text
  return seen === text ? NONE : changesBetween(seen, text) ?? NONE
}
/** The outside changes in `text`, the tab's text now (none while it isn't known). */
export function useChanges(key: string, text: string | null): Change[] {
  const entry = useSeen(s => s[key])
  return useMemo(() => text === null ? NONE : changesIn(entry, text), [entry, text])
}
export const changesNow = (key: string, text: string) => changesIn(useSeen.getState()[key], text)

const starts = (lines: string[]) => {
  const at = [0]
  for (const line of lines) at.push(at[at.length - 1] + line.length)
  return at
}

/** What `seen` → `text` changed, as ranges of `text`; null when too far apart to compare. */
export function changesBetween(seen: string, text: string): Change[] | null {
  const a = splitLines(seen), b = splitLines(text)
  const hunks = diffItems(a, b)
  if (!hunks) return null
  const sa = starts(a), sb = starts(b)
  return hunks.map(h => {
    const from = sb[h.b0], to = sb[h.b1], was = seen.slice(sa[h.a0], sa[h.a1])
    const change: Change = {from, to, was, words: [], removed: []}
    if (was && to > from && was.length + to - from <= WORD_LIMIT) {
      const before = was.match(WORD) || [], after = text.slice(from, to).match(WORD) || []
      const words = diffItems(before, after)
      const wa = starts(before), wb = starts(after)
      // Words, not runs of space: a reflowed line marks nothing extra.
      const solid = (items: string[], i: number, j: number) => items.slice(i, j).some(w => /\S/.test(w))
      for (const w of words || []) {
        if (w.b1 > w.b0 && solid(after, w.b0, w.b1)) change.words.push({from: from + wb[w.b0], to: from + wb[w.b1]})
        if (w.a1 > w.a0 && solid(before, w.a0, w.a1)) change.removed.push({from: wa[w.a0], to: wa[w.a1]})
      }
    }
    return change
  })
}
