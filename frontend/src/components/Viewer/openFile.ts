import {createContext} from 'react'
import {useToasts} from '../../toasts'
import {useStore, viewerKey, type ViewerTab} from '../../store'

/** How a file opens in a tab: one place for the file explorer, links in
 *  documents and a LaTeX source's \input. PDFs and pictures open in their
 *  viewers; text is read from disk and edited (in its own encoding); what isn't
 *  text, or is too big to edit, opens as a file tab (FileView), which plays
 *  audio and video, edits Office files and offers the download. */

export const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico', 'avif'])
export const VIDEO = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv'])
export const AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac', 'opus'])
// Office files open as file tabs (FileView), each in an editor: Hangul in
// rhwp's (HwpView), Word, Excel and PowerPoint in BetterOffice's
// (OfficeEditor), their old formats read-only through LibreOffice's OOXML copy.
export const HANGUL = new Set(['hwp', 'hwpx'])
export const OFFICE_DOCS = new Set(['docx', 'xlsx', 'xlsm', 'pptx', 'doc', 'odt', 'rtf', 'xls', 'ods', 'ppt', 'odp'])
export const OFFICE = new Set([...HANGUL, ...OFFICE_DOCS])
// Never text, whatever their size: opening them as text could only show noise.
const BINARY = new Set(['zip', 'gz', 'tgz', 'tar', '7z', 'rar', 'bz2', 'xz', 'zst',
  'pkl', 'pickle', 'npy', 'npz', 'h5', 'hdf5', 'nc', 'parquet', 'feather', 'arrow', 'pt', 'pth', 'ckpt', 'onnx', 'safetensors',
  'pyc', 'so', 'o', 'a', 'dll', 'exe', 'bin', 'dmg', 'iso', 'db', 'sqlite', 'sqlite3', 'mat', 'fig', 'sav', 'dta', 'rds', 'rdata',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'jar', 'class', 'whl', 'tif', 'tiff', 'heic', 'psd', 'ai', 'eps', 'dvi', 'xcf', 'fmu'])
const MARKDOWN = new Set(['md', 'markdown', 'mdx', 'qmd', 'rmd'])
const TEXT_MAX = 10 * 1024 * 1024   // the server's limit for reading a file as text

/** A name's extension in lower case; a few files are known by their whole name. */
export function extOf(name: string) {
  const lower = name.toLowerCase()
  if (/^(makefile|dockerfile|gnumakefile|cmakelists\.txt|\.bashrc|\.zshrc|\.profile|\.bash_profile|\.env)$/.test(lower)) return lower
  const dot = lower.lastIndexOf('.')
  return dot > 0 ? lower.slice(dot + 1) : ''
}

const LANGS: Record<string, string> = {
  py: 'python', pyi: 'python', pyw: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx', json: 'json', jsonc: 'json', geojson: 'json',
  html: 'html', htm: 'html', xhtml: 'html', xml: 'xml', xsl: 'xml', plist: 'xml', svg: 'xml', css: 'css', scss: 'css', less: 'css',
  c: 'cpp', h: 'cpp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cu: 'cpp', java: 'java', rs: 'rust', go: 'go', sql: 'sql',
  yaml: 'yaml', yml: 'yaml', md: 'markdown', markdown: 'markdown', mdx: 'markdown', qmd: 'markdown', rmd: 'markdown',
  tex: 'latex', ltx: 'latex', sty: 'latex', cls: 'latex', bib: 'latex', dtx: 'latex',
  r: 'r', sh: 'shell', bash: 'shell', zsh: 'shell', ksh: 'shell', '.bashrc': 'shell', '.zshrc': 'shell', '.profile': 'shell', '.bash_profile': 'shell',
  '.env': 'properties', env: 'properties', toml: 'toml', ini: 'properties', cfg: 'properties', conf: 'properties', properties: 'properties',
  dockerfile: 'dockerfile', makefile: 'shell', gnumakefile: 'shell', mk: 'shell', 'cmakelists.txt': 'cmake', cmake: 'cmake',
  diff: 'diff', patch: 'diff', jl: 'julia', lua: 'lua', pl: 'perl', pm: 'perl', rb: 'ruby', swift: 'swift', kt: 'kotlin', kts: 'kotlin',
  scala: 'scala', cs: 'csharp', dart: 'dart', m: 'octave', mo: 'modelica', f: 'fortran', for: 'fortran', f90: 'fortran', f95: 'fortran', f03: 'fortran',
  hs: 'haskell', erl: 'erlang', clj: 'clojure', proto: 'protobuf', ps1: 'powershell', vhd: 'vhdl', vhdl: 'vhdl', v: 'verilog', sv: 'verilog',
  tcl: 'tcl', groovy: 'groovy', gradle: 'groovy', sas: 'sas', nginx: 'nginx',
}
/** The editor's language for a file, by its name ('' for plain text). */
export const langOf = (name: string) => LANGS[extOf(name)] || ''

export const rawUrl = (path: string) => `/api/file-raw?path=${encodeURIComponent(path)}`

/** Open `path` in a tab (or show the one open). `size`, when known, spares
 *  reading a file too big to edit. False when nothing opened. */
export async function openPath(path: string, ownerKey: string, size?: number): Promise<boolean> {
  const name = path.slice(path.lastIndexOf('/') + 1), ext = extOf(name)
  const open = (tab: Pick<ViewerTab, 'type' | 'content' | 'lang'> & Partial<ViewerTab>) => {
    useStore.getState().openTab({id: path, path, name, ...tab}, ownerKey)
    return true
  }
  if (ext === 'pdf') return open({type: 'pdf', content: rawUrl(path), lang: ''})
  if (IMAGES.has(ext)) return open({type: 'image', content: rawUrl(path), lang: ''})
  if (VIDEO.has(ext) || AUDIO.has(ext) || OFFICE.has(ext) || BINARY.has(ext) || (size ?? 0) > TEXT_MAX) return open({type: 'file', content: rawUrl(path), lang: ''})
  let res: Response
  try { res = await fetch(`/api/file?path=${encodeURIComponent(path)}`, {credentials: 'include'}) } catch { useToasts.getState().push('파일을 읽지 못했습니다. 연결을 확인해 주세요.'); return false }
  if (res.status === 413) return open({type: 'file', content: rawUrl(path), lang: ''})
  const file = await res.json().catch(() => null)
  if (!res.ok || !file) { useToasts.getState().push(`${name}: ${typeof file?.error === 'string' ? file.error : '파일을 읽지 못했습니다.'}`); return false }
  if (file.binary) return open({type: 'file', content: rawUrl(path), lang: ''})
  if (typeof file.content !== 'string') return false
  const type: ViewerTab['type'] = ext === 'ipynb' ? 'notebook' : ext === 'tex' ? 'latex' : MARKDOWN.has(ext) ? 'markdown' : 'code'
  return open({type, content: file.content, lang: ext === 'ipynb' ? 'json' : langOf(name), version: file.version,
    ...(file.encoding && file.encoding !== 'utf-8' ? {encoding: file.encoding} : {})})
}

/** Open a page or document a link or an \input names. */
export const openFileTab = (path: string, ownerKey: string) => void openPath(path, ownerKey)

/** Opens a file a session's conversation names, at a line of it (0: none).
 *  The workspace gives one that leaves the conversation in view where it can. */
export const OpenNamed = createContext((_session: string, path: string, _line: number): void => openFileTab(path, viewerKey(useStore.getState())))

const FOLDER = 'agentboard:show-folder'
let folder = '', asked = 0
/** Show a folder in the workspace's file explorer, opened down to it. */
export function openFolder(path: string) {
  folder = path; asked = Date.now()
  window.dispatchEvent(new Event(FOLDER))
}
/** Hears of a folder to show, also one asked for a moment before the listener was there:
 *  the explorer opens and each level of it loads first. True from the listener: it is shown. */
export function onFolder(listener: (path: string) => boolean | void) {
  const hear = () => { if (folder && Date.now() - asked < 10_000 && listener(folder)) folder = '' }
  hear()
  window.addEventListener(FOLDER, hear)
  return () => window.removeEventListener(FOLDER, hear)
}
