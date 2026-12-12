/** What each line of a unified diff (`git diff`) is. A file's header runs from
 *  its `diff ` line to its first `@@`; only there are `---`/`+++` file names.
 *  Inside a hunk a removed `---` (a Markdown rule, YAML front matter) or an
 *  added `++x` is still a change. */
export type DiffLine = 'file' | 'meta' | 'hunk' | 'add' | 'del' | 'ctx'

export function diffKinds(lines: string[]): DiffLine[] {
  let header = true
  return lines.map(line => {
    if (line.startsWith('diff ')) { header = true; return 'file' }
    if (line.startsWith('@@')) { header = false; return 'hunk' }
    if (header || line.startsWith('\\')) return 'meta'   // `\ No newline at end of file`
    return line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'ctx'
  })
}
