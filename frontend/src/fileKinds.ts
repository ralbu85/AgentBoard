import type {ViewerTab} from './store'

/** What kind of file something is, shown the same way in the file explorer, a
 *  tab and a document's toolbar: a short mark in the kind's colour
 *  (`--kind-<family>` in index.css). A family groups kinds read the same way. */
export interface FileKind { mark: string; name: string; family: string }

const KINDS: Record<string, FileKind> = {
  tex: {mark: 'TEX', name: 'LaTeX 원본', family: 'tex'},
  sty: {mark: 'STY', name: 'LaTeX 양식', family: 'tex'},
  cls: {mark: 'CLS', name: 'LaTeX 양식', family: 'tex'},
  bib: {mark: 'BIB', name: '참고문헌 목록', family: 'tex'},
  pdf: {mark: 'PDF', name: 'PDF', family: 'pdf'},
  md: {mark: 'MD', name: 'Markdown 문서', family: 'doc'},
  markdown: {mark: 'MD', name: 'Markdown 문서', family: 'doc'},
  mdx: {mark: 'MDX', name: 'Markdown 문서', family: 'doc'},
  qmd: {mark: 'QMD', name: 'Quarto 문서', family: 'doc'},
  rmd: {mark: 'RMD', name: 'R Markdown 문서', family: 'doc'},
  txt: {mark: 'TXT', name: '텍스트', family: 'plain'},
  log: {mark: 'LOG', name: '기록', family: 'plain'},
  html: {mark: 'HTML', name: 'HTML 페이지', family: 'web'},
  htm: {mark: 'HTML', name: 'HTML 페이지', family: 'web'},
  css: {mark: 'CSS', name: '스타일', family: 'web'},
  ipynb: {mark: 'NB', name: 'Jupyter 노트북', family: 'nb'},
  csv: {mark: 'CSV', name: '표 데이터', family: 'data'},
  tsv: {mark: 'TSV', name: '표 데이터', family: 'data'},
  xlsx: {mark: 'XLS', name: '엑셀', family: 'data'},
  xls: {mark: 'XLS', name: '엑셀', family: 'data'},
  json: {mark: 'JSON', name: '데이터', family: 'data'},
  yaml: {mark: 'YAML', name: '설정', family: 'data'},
  yml: {mark: 'YAML', name: '설정', family: 'data'},
  toml: {mark: 'TOML', name: '설정', family: 'data'},
  xml: {mark: 'XML', name: '데이터', family: 'data'},
  png: {mark: 'IMG', name: '그림', family: 'image'},
  jpg: {mark: 'IMG', name: '그림', family: 'image'},
  jpeg: {mark: 'IMG', name: '그림', family: 'image'},
  gif: {mark: 'IMG', name: '그림', family: 'image'},
  webp: {mark: 'IMG', name: '그림', family: 'image'},
  svg: {mark: 'SVG', name: '그림', family: 'image'},
  docx: {mark: 'DOC', name: 'Word 문서', family: 'office'},
  doc: {mark: 'DOC', name: 'Word 문서', family: 'office'},
  pptx: {mark: 'PPT', name: '발표 자료', family: 'office'},
  hwp: {mark: 'HWP', name: '한글 문서', family: 'office'},
  hwpx: {mark: 'HWP', name: '한글 문서', family: 'office'},
  py: {mark: 'PY', name: 'Python', family: 'code'},
  js: {mark: 'JS', name: 'JavaScript', family: 'code'},
  mjs: {mark: 'JS', name: 'JavaScript', family: 'code'},
  jsx: {mark: 'JSX', name: 'JavaScript', family: 'code'},
  ts: {mark: 'TS', name: 'TypeScript', family: 'code'},
  tsx: {mark: 'TSX', name: 'TypeScript', family: 'code'},
  sh: {mark: 'SH', name: '셸 스크립트', family: 'code'},
  r: {mark: 'R', name: 'R', family: 'code'},
}

/** A file by its name: the kind its extension says, or (a program we don't
 *  name) its extension in capitals. */
export function kindOfName(name: string): FileKind {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase() || ''
  return KINDS[ext] || {mark: ext ? ext.toUpperCase().slice(0, 4) : 'FILE', name: ext ? `${ext} 파일` : '파일', family: ext ? 'code' : 'plain'}
}

export function kindOfTab(tab: ViewerTab): FileKind {
  if (tab.type === 'browser') return {mark: 'WEB', name: '웹 페이지', family: 'web'}
  if (tab.type === 'diff') return {mark: 'DIFF', name: '변경사항', family: 'plain'}
  if (tab.id.startsWith('log:')) return {mark: 'LOG', name: '터미널 전체 기록', family: 'plain'}
  return kindOfName(tab.name)
}
