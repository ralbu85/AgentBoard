/** Reading text files from disk: the one request behind opening a file, a tab
 *  another device opened and a tab restored after a reload. */
export interface FileRead {status: number; content?: string; binary?: boolean; version?: string; encoding?: string; signature?: string; error?: string}

// Which bytes on disk (/api/file-stat's signature) a version read or written here was,
// so a tab that has just been given its text doesn't ask for all of it again.
const signatures = new Map<string, {version: string; signature: string}>()
export function noteOnDisk(path: string, version?: string, signature?: string) {
  if (!version || !signature) return
  signatures.delete(path); signatures.set(path, {version, signature})
  if (signatures.size > 500) signatures.delete(signatures.keys().next().value!)
}
/** The signature the file had when its content was `version`; '' if that wasn't seen here. */
export const signatureOf = (path: string, version?: string) => {
  const seen = signatures.get(path)
  return seen && seen.version === version ? seen.signature : ''
}

async function ask(path: string): Promise<FileRead> {
  const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`, {credentials: 'include'})
  const file = await res.json().catch(() => ({}))
  noteOnDisk(path, file?.version, file?.signature)
  return {...file, status: res.status}
}

const FRESH = 10_000   // ms a file read ahead of its click is good for; its tab then checks the disk itself
const ahead = new Map<string, {at: number; read: Promise<FileRead>}>()
/** Read a file the pointer rests on: by the click its text is here or on its way. */
export function readAhead(path: string) {
  for (const [old, {at}] of ahead) if (Date.now() - at >= FRESH) ahead.delete(old)
  if (ahead.has(path)) return
  const read = ask(path)
  read.catch(() => ahead.delete(path))
  ahead.set(path, {at: Date.now(), read})
}
export function readText(path: string): Promise<FileRead> {
  const hit = ahead.get(path)
  ahead.delete(path)
  return hit && Date.now() - hit.at < FRESH ? hit.read.catch(() => ask(path)) : ask(path)
}
