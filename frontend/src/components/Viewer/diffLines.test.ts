import { expect, it } from 'vitest'
import { diffKinds } from './diffLines'

it('reads --- and +++ as file names only in a file header', () => {
  const diff = [
    'diff --git a/notes.qmd b/notes.qmd',
    'index 3b18e51..a1d4c2f 100644',
    '--- a/notes.qmd',
    '+++ b/notes.qmd',
    '@@ -1,4 +1,3 @@',
    '----',            // a removed YAML front matter line `---`
    ' title: x',
    '+++x',            // an added line `++x`
    '-- a SQL comment',
    '\\ No newline at end of file',
    'diff --git a/new.txt b/new.txt',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new.txt',
    '@@ -0,0 +1 @@',
    '+hello',
  ]
  expect(diffKinds(diff)).toEqual([
    'file', 'meta', 'meta', 'meta', 'hunk', 'del', 'ctx', 'add', 'del', 'meta',
    'file', 'meta', 'meta', 'meta', 'hunk', 'add',
  ])
})
