/** The Hangul engine's WebAssembly (29 MB), kept by the page in Cache Storage.
 *  The gateway forbids the browser's own cache (no-store), so without this
 *  every Hangul file would fetch it again. The viewer (HwpView) and the editor
 *  (rhwp-studio, built with this file: frontend/scripts/build-rhwp-studio.mjs)
 *  share one entry, named by the file's hashed name; a new engine is a new
 *  name and the old entry is dropped. Without Cache Storage (a plain HTTP
 *  address) it is fetched each time. Self-contained: the studio build takes
 *  this file as it is. */

const CACHE = 'agentboard-rhwp'

export async function wasmBytes(url: string): Promise<ArrayBuffer> {
  const name = url.split('?')[0].split('/').pop() || url
  const key = `/rhwp-engine/${name}`
  try {
    const cache = await caches.open(CACHE)
    const hit = await cache.match(key)
    if (hit) return await hit.arrayBuffer()
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const bytes = await res.clone().arrayBuffer()
    for (const old of await cache.keys()) await cache.delete(old)
    await cache.put(key, res)
    return bytes
  } catch {
    return (await fetch(url)).arrayBuffer()
  }
}
