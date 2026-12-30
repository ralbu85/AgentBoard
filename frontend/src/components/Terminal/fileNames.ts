import {useCallback, useEffect, useRef, useState} from 'react'

/** The files an agent's words name: code set into a sentence (`sections/ch2.tex`,
 *  Claude) and links to a file (`[ch2.tex](file:///…#L12-L20)`, Antigravity and
 *  Codex). The server says which of them are here (`/api/conversations/{id}/files`),
 *  and only those become links: a name that opens nothing stays text. */

export interface Found {paths: string[]; folder: boolean; cut: boolean}
export type Files = Record<string, Found>
export interface Named {name: string; line: number}

const LINE = /(?::(\d+)(?:[-–:]\d+)*|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/
const WHOLE = /^(?:Makefile|Dockerfile|LICENSE|README)$/
const MOST = 400   // names, and files of the agent's tools, in one request

/** The file a piece of code names, and the line after it (`a.py:12`, `a.py#L3-L9`; 0 without
 *  one). Null when it can't be one: a word, a command, a formula, `1/30`. */
export function fileNamed(text: string): Named | null {
  const at = LINE.exec(text = text.trim()), name = at ? text.slice(0, at.index) : text
  if (name.length > 1000 || /[\r\n*=|<>"]|:\/\//.test(name) || !/\p{L}/u.test(name)) return null
  if (!/\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(name) && !WHOLE.test(name) && !(/^[^ ]*\/[^ ]*$|^(?:~|\.\.?)?\/|\/$/.test(name))) return null
  return {name, line: Number(at?.[1] || at?.[2] || 0)}
}

/** The file a link's address names: `file:///…`, a whole path or one from the agent's folder. Null for the web. */
export function linkedFile(href: string): Named | null {
  const address = href.replace(/^file:\/\/(?:localhost)?(?=\/)/i, '')
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|[#?])/i.test(address)) return null
  const hash = address.indexOf('#'), path = (hash < 0 ? address : address.slice(0, hash)).split('?')[0]
  let name = path
  try { name = decodeURIComponent(path) } catch { /* a percent sign of its own */ }
  const line = hash < 0 ? null : LINE.exec(address.slice(hash))
  return fileNamed(name + (line ? line[0] : ''))
}

const NAMES = 'a[data-file], :not(pre) > code'
const namedBy = (node: HTMLElement): Named | null => node.tagName === 'A' ? {name: node.dataset.file!, line: Number(node.dataset.line) || 0}
  : node.closest('a') ? null : fileNamed(node.textContent || '')

/** Every name in a message that could be a file. */
export const namesIn = (root: Element) =>
  [...root.querySelectorAll<HTMLElement>(NAMES)].map(node => namedBy(node)?.name).filter((name): name is string => !!name)

/** A path as it reads from the workspace; whole when it is somewhere else. */
export const fromWorkspace = (path: string, cwd: string) => {
  const root = cwd.replace(/\/+$/, '') + '/'
  return cwd && path.startsWith(root) ? path.slice(root.length) : path
}

/** What a link's tooltip says: where the file is. */
export const whereabouts = (found: Found, line: number, cwd: string) => found.paths.length > 1
  ? `이름이 같은 ${found.folder ? '폴더가' : '파일이'} 여러 개 있습니다. 눌러서 고르세요.`
  : fromWorkspace(found.paths[0], cwd) + (line ? ` · ${line}행` : '')

/** Names in a message that are files or folders here become links; the rest stay as they are. */
export function linkNames(root: Element, files: Files, cwd: string) {
  for (const node of root.querySelectorAll<HTMLElement>(NAMES)) {
    const named = namedBy(node), found = named && files[named.name]
    if (!found) continue
    let link = node
    if (node.tagName !== 'A') {
      link = document.createElement('a')
      link.dataset.file = named.name
      if (named.line) link.dataset.line = String(named.line)
      node.replaceWith(link)
      link.append(node)
    }
    link.className = 'file-link'
    if (!found.folder && found.paths.length === 1) link.dataset.warmFile = found.paths[0]; else delete link.dataset.warmFile
    link.tabIndex = 0
    link.setAttribute('role', 'link')
    link.title = whereabouts(found, named.line, cwd)
  }
}

/** The names of one conversation as they are on disk. Those asked for together go in
 *  one request, with the names not found so far: agents name a file before they write it. */
const foundBefore = new Map<string, Files>()   // by session: the links of a conversation turned back to stand at once
export const forgetFiles = () => foundBefore.clear()
export function useFiles(sessionId: string, touched: () => string[]) {
  const [files, setFiles] = useState<Files>(() => foundBefore.get(sessionId) || {})
  const known = useRef<Files>({}), wanted = useRef(new Set<string>()), timer = useRef(0)
  const near = useRef(touched); near.current = touched
  useEffect(() => {
    known.current = {}; wanted.current.clear(); setFiles(foundBefore.get(sessionId) || {})
    return () => { window.clearTimeout(timer.current); timer.current = 0 }
  }, [sessionId])
  const ask = useCallback((names: string[]) => {
    const missing = names.filter(name => !known.current[name])
    for (const name of missing) { wanted.current.delete(name); wanted.current.add(name) }   // the newest last
    if (!missing.length || timer.current) return
    timer.current = window.setTimeout(async () => {
      timer.current = 0
      const asked = [...wanted.current].slice(-MOST), last = (path: string) => path.slice(path.replace(/\/+$/, '').lastIndexOf('/') + 1)
      const ends = new Set(asked.map(last))
      const body = {names: asked, near: [...new Set(near.current())].filter(path => ends.has(last(path))).slice(-MOST)}
      try {
        const response = await fetch(`/api/conversations/${encodeURIComponent(sessionId)}/files`,
          {method: 'POST', credentials: 'include', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
        if (!response.ok) return
        const found: Files = (await response.json()).files || {}
        for (const name of Object.keys(found)) wanted.current.delete(name)
        known.current = {...known.current, ...found}
        // What was found the last time and is gone now is a link no more.
        setFiles(before => {
          const gone = asked.filter(name => before[name] && !found[name])
          if (!gone.length && !Object.keys(found).length) return before
          const next = {...before, ...known.current}
          for (const name of gone) delete next[name]
          foundBefore.delete(sessionId); foundBefore.set(sessionId, next)
          if (foundBefore.size > 30) foundBefore.delete(foundBefore.keys().next().value!)
          return next
        })
      } catch { /* The names stay text; the next message asks again. */ }
    }, 50)
  }, [sessionId])
  return {files, ask}
}
