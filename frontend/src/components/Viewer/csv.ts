/** A CSV or TSV file's rows as RFC 4180 reads them: a quoted field may hold
 *  the delimiter, doubled quotes ("") and line breaks. */

const CANDIDATES = [',', ';', '\t', '|']

/** The delimiter: a tab for .tsv, else the candidate the first line uses most
 *  outside quotes (Excel writes ';' where ',' is the decimal mark). */
export function delimiterOf(text: string, name: string) {
  if (/\.tsv$/i.test(name)) return '\t'
  const counts = new Map(CANDIDATES.map(c => [c, 0]))
  let quoted = false
  for (const ch of text.slice(0, 20_000)) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '\n') break
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1)
  }
  let best = ','
  for (const [c, n] of counts) if (n > counts.get(best)!) best = c
  return best
}

/** Up to `limit` rows; `more` when the file has others. */
export function parseCsv(text: string, delimiter: string, limit = Infinity): {rows: string[][]; more: boolean} {
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false, i = 0
  const endRow = () => { row.push(field); rows.push(row); row = []; field = '' }
  if (text.charCodeAt(0) === 0xfeff) i = 1   // a byte-order mark is not part of the first field
  for (; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') field += ch
      else if (text[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === delimiter) { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      endRow()
      if (rows.length >= limit) return {rows, more: i + 1 < text.length}
    } else field += ch
  }
  if (field !== '' || row.length) endRow()
  return {rows, more: false}
}
