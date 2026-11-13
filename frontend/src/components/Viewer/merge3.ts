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
