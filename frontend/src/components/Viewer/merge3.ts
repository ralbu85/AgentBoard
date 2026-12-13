// Three-way merge by lines, for a file the tab and an agent both changed since
// the version the tab last saw: each side's changes go in where the other left
// the lines alone. Lines both sides changed (differently) make it a conflict.

interface Hunk { start: number; end: number; lines: string[] }   // base[start, end) became `lines`

// Diffs needing more edits than this aren't compared (the cost grows with the
// file times the edits); the tab then asks which version to keep.
const MAX_EDITS = 2000

const split = (text: string) => text ? text.split(/(?<=\n)/) : []

/** Where `other` differs from `base` (Myers' diff on line ids), in base order; null when too far apart. */
function hunks(base: number[], other: number[], lines: string[]): Hunk[] | null {
  let pre = 0, suf = 0
  while (pre < base.length && pre < other.length && base[pre] === other[pre]) pre++
  while (suf < base.length - pre && suf < other.length - pre && base[base.length - 1 - suf] === other[other.length - 1 - suf]) suf++
  const a = base.slice(pre, base.length - suf), b = other.slice(pre, other.length - suf)
  const n = a.length, m = b.length
  const at = (from: number, to: number) => lines.slice(pre + from, pre + to)
  if (!n || !m) return n || m ? [{start: pre, end: pre + n, lines: at(0, m)}] : []
  // v[k] (offset by max): the furthest x on diagonal k; trace[d] is v[-d..d] before step d.
  const max = n + m, v = new Int32Array(2 * max + 2), trace: Int32Array[] = []
  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    if (d > MAX_EDITS) return null
    trace.push(v.slice(max - d, max + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || k !== d && v[max + k - 1] < v[max + k + 1] ? v[max + k + 1] : v[max + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) { x++; y++ }
      v[max + k] = x
      if (x >= n && y >= m) { found = d; break }
    }
  }
  // Walk back through the trace collecting the lines both keep.
  const kept: [number, number][] = []
  let x = n, y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d], get = (k: number) => prev[k + d]   // prev covers -d..d (it holds -(d-1)..d-1 of step d-1)
    const k = x - y
    const back = k === -d || k !== d && get(k - 1) < get(k + 1) ? k + 1 : k - 1
    const px = get(back), py = px - back
    while (x > px + (back === k - 1 ? 1 : 0) && y > py + (back === k + 1 ? 1 : 0)) { x--; y--; kept.push([x, y]) }
    x = px; y = py
  }
  while (x > 0 && y > 0) { x--; y--; kept.push([x, y]) }
  kept.reverse().push([n, m])
  const out: Hunk[] = []
  let i = 0, j = 0
  for (const [ki, kj] of kept) {
    if (ki > i || kj > j) out.push({start: pre + i, end: pre + ki, lines: at(j, kj)})
    i = ki + 1; j = kj + 1
  }
  return out
}

export const splitLines = split

/** Where `b` differs from `a`, item by item (lines, words): a[a0, a1) became b[b0, b1), in order; null when too far apart. */
export function diffItems(a: string[], b: string[]): {a0: number; a1: number; b0: number; b1: number}[] | null {
  const ids = new Map<string, number>()
  const encode = (items: string[]) => items.map(item => { let id = ids.get(item); if (id === undefined) ids.set(item, id = ids.size); return id })
  const found = hunks(encode(a), encode(b), b)
  if (!found) return null
  let shift = 0
  return found.map(h => {
    const b0 = h.start + shift
    shift += h.lines.length - (h.end - h.start)
    return {a0: h.start, a1: h.end, b0, b1: b0 + h.lines.length}
  })
}

/** `mine` and `theirs` both started from `base`: theirs with mine's changes in it, and where both
 *  changed the same lines, mine's version of them. Null when too far apart to compare. */
export function mergeOver(base: string, mine: string, theirs: string): string | null {
  if (mine === base) return theirs
  if (theirs === base || mine === theirs) return mine
  const b = split(base), m = split(mine), t = split(theirs)
  const ours = diffItems(b, m), other = diffItems(b, t)
  if (!ours || !other) return null
  const all = [...ours.map(h => ({...h, mine: true})), ...other.map(h => ({...h, mine: false}))]
    .sort((x, y) => x.a0 - y.a0 || x.a1 - y.a1)
  // Ranges overlap, or one inserts strictly inside the other, or both insert at one place.
  const meets = (s: number, e: number, h: {a0: number; a1: number}) => s === e && h.a0 === h.a1 ? s === h.a0 : s < h.a1 && h.a0 < e
  let out = '', pos = 0
  for (let i = 0; i < all.length;) {
    const group = [all[i]]
    let start = all[i].a0, end = all[i].a1
    for (i++; i < all.length && meets(start, end, all[i]); i++) { group.push(all[i]); end = Math.max(end, all[i].a1) }
    out += b.slice(pos, start).join('')
    if (group.length === 1) {
      const h = group[0]
      out += (h.mine ? m : t).slice(h.b0, h.b1).join('')
    } else {
      // Both sides changed these lines: mine's version of them.
      let at = start
      for (const h of group) if (h.mine) { out += b.slice(at, h.a0).join('') + m.slice(h.b0, h.b1).join(''); at = h.a1 }
      out += b.slice(at, end).join('')
    }
    pos = end
  }
  return out + b.slice(pos).join('')
}

// Two changes collide when their base ranges overlap, or one inserts inside or at an edge of the other.
const clash = (x: Hunk, y: Hunk) => x.start <= y.end && y.start <= x.end
  && !(x.start < x.end && y.start < y.end && (x.end === y.start || y.end === x.start))

/** `mine` and `theirs` both started from `base`: both sets of changes, or null when they collide. */
export function merge3(base: string, mine: string, theirs: string): string | null {
  if (mine === base || mine === theirs) return theirs
  if (theirs === base) return mine
  const ids = new Map<string, number>()
  const encode = (lines: string[]) => lines.map(line => { let id = ids.get(line); if (id === undefined) ids.set(line, id = ids.size); return id })
  const b = split(base), m = split(mine), t = split(theirs)
  const eb = encode(b), ours = hunks(eb, encode(m), m), other = hunks(eb, encode(t), t)
  if (!ours || !other) return null
  const all: Hunk[] = []
  let i = 0, j = 0
  while (i < ours.length || j < other.length) {
    const x = ours[i], y = other[j]
    if (x && y && clash(x, y)) {
      // The same change made on both sides goes in once.
      if (x.start !== y.start || x.end !== y.end || x.lines.join('') !== y.lines.join('')) return null
      all.push(x); i++; j++
    } else if (x && (!y || x.start < y.start)) { all.push(x); i++ }
    else { all.push(y); j++ }
  }
  let out = '', pos = 0
  for (const h of all) { out += b.slice(pos, h.start).join('') + h.lines.join(''); pos = h.end }
  return out + b.slice(pos).join('')
}
