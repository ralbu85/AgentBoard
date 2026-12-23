import {expect, it} from 'vitest'
import {fileNamed, fromWorkspace, linkNames, linkedFile, namesIn, whereabouts, type Files} from './fileNames'

const one = (path: string, folder = false) => ({paths: [path], folder, cut: false})

it('takes a piece of code for a file only when it could be one', () => {
  expect(['sections/ch2.tex', 'a.py:12', 'a.py:12-20', 'src/a.ts:12:5', 'a.py#L3-L9', 'a.py#L7', '결과 표.xlsx', 'Makefile', '.gitignore', 'docs/', '~/notes'].map(fileNamed)).toEqual([
    {name: 'sections/ch2.tex', line: 0}, {name: 'a.py', line: 12}, {name: 'a.py', line: 12}, {name: 'src/a.ts', line: 12}, {name: 'a.py', line: 3},
    {name: 'a.py', line: 7}, {name: '결과 표.xlsx', line: 0}, {name: 'Makefile', line: 0}, {name: '.gitignore', line: 0}, {name: 'docs/', line: 0}, {name: '~/notes', line: 0}])
  expect(['/w/a b/c', './a b/', '2026 봄/'].map(text => fileNamed(text)?.name)).toEqual(['/w/a b/c', './a b/', '2026 봄/'])
  expect(['x', 'npm test', 'rm -r a/b', '3.5', 'v0.3', '10:30', '1/30', '*.tex', '=A(B2:B9)/COUNT(C2:C9)', '14.85 → 0.24회/h', 'https://a.b/c.md', 'a\nb.py', '', 'useState'].map(fileNamed)).toEqual(Array(14).fill(null))
})

it('reads the file a link names, as each agent writes its address', () => {
  expect(linkedFile('file:///w/paper%20A/%EB%B3%B8%EB%AC%B8.tex#L12-L20')).toEqual({name: '/w/paper A/본문.tex', line: 12})
  expect(linkedFile('/w/a.py:7')).toEqual({name: '/w/a.py', line: 7})
  expect(linkedFile('docs/a%23b.md')).toEqual({name: 'docs/a#b.md', line: 0})
  expect(linkedFile('100%.md')).toEqual({name: '100%.md', line: 0})
  expect(['https://a.b/c.md', 'mailto:a@b.c', '//host/a.md', '#top', 'javascript:alert(1)//a.md', 'C:\\a.md'].map(linkedFile)).toEqual(Array(6).fill(null))
})

it('links the names that are files here, once, and leaves every other piece of code as it is', () => {
  const root = document.createElement('div')
  root.innerHTML = '<p><code>a.tex:3</code> <code>gone.tex</code> <strong><code>main.tex</code></strong> <a data-file="/w/b.py" data-line="9">b</a> <a data-file="/w/gone.py">g</a> <a href="https://x.y"><code>c.md</code></a></p><pre><code>a.tex</code></pre>'
  expect(namesIn(root)).toEqual(['a.tex', 'gone.tex', 'main.tex', '/w/b.py', '/w/gone.py'])
  const files: Files = {'a.tex': one('/w/a.tex'), 'main.tex': {paths: ['/w/p/main.tex', '/w/q/main.tex'], folder: false, cut: false}, '/w/b.py': one('/w/b.py'), 'c.md': one('/w/c.md')}
  linkNames(root, files, '/w')
  linkNames(root, files, '/w')
  expect([...root.querySelectorAll<HTMLElement>('.file-link')].map(a => [a.textContent, a.dataset.file, a.dataset.line, a.title])).toEqual([
    ['a.tex:3', 'a.tex', '3', 'a.tex · 3행'], ['main.tex', 'main.tex', undefined, '이름이 같은 파일이 여러 개 있습니다. 눌러서 고르세요.'], ['b', '/w/b.py', '9', 'b.py · 9행']])
  expect(root.querySelector('pre a, a a')).toBeNull()
})

it('writes a path from the workspace it is in', () => {
  expect([fromWorkspace('/w/a/b.md', '/w'), fromWorkspace('/w/a/b.md', '/w/'), fromWorkspace('/w2/b.md', '/w'), fromWorkspace('/w/b.md', '')]).toEqual(['a/b.md', 'a/b.md', '/w2/b.md', '/w/b.md'])
  expect(whereabouts({paths: ['/w/a/x', '/w/b/x'], folder: true, cut: false}, 0, '/w')).toBe('이름이 같은 폴더가 여러 개 있습니다. 눌러서 고르세요.')
})
