/** Rows of cells as a spreadsheet shows them: column letters on top, row
 *  numbers on the left, numbers right-aligned in even figures. A first row of
 *  names stays on top as the table scrolls. */

const NUMBER = /^[-+]?(\d{1,3}(,\d{3})+|\d*)(\.\d+)?([eE][-+]?\d+)?%?$/
const isNumber = (cell: string) => cell !== '' && cell !== '-' && cell !== '.' && NUMBER.test(cell.trim())

export const columnName = (n: number) => {
  let name = ''
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name
  return name
}

/** A first row of names over the data: every cell filled, none a number. */
export const hasHeader = (rows: string[][]) =>
  rows.length > 1 && rows[0].length > 0 && rows[0].every(cell => cell.trim() !== '' && !isNumber(cell))

export function DataTable({rows, more, note}: {rows: string[][]; more?: boolean; note?: string}) {
  const width = rows.reduce((n, row) => Math.max(n, row.length), 0)
  const header = hasHeader(rows)
  const columns = Array.from({length: width}, (_, c) => c)
  const cells = (row: string[]) => columns.map(c => {
    const cell = row[c] ?? ''
    return <td key={c} className={isNumber(cell) ? 'num' : undefined}>{cell}</td>
  })
  if (!rows.length) return <div className="viewer-empty">빈 표입니다.</div>
  return <div className="data-table-wrap">
    <table className="data-table">
      <thead>
        <tr><th className="corner"/>{columns.map(c => <th key={c} scope="col">{columnName(c)}</th>)}</tr>
        {header && <tr className="names"><th scope="row">1</th>{columns.map(c => <th key={c} scope="col">{rows[0][c] ?? ''}</th>)}</tr>}
      </thead>
      <tbody>
        {rows.slice(header ? 1 : 0).map((row, i) => <tr key={i}><th scope="row">{i + (header ? 2 : 1)}</th>{cells(row)}</tr>)}
      </tbody>
    </table>
    {(more || note) && <p className="data-table-note">{more ? `처음 ${rows.length.toLocaleString()}행만 보여 줍니다. ` : ''}{note}</p>}
  </div>
}
