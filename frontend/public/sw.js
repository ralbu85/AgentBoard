/* AgentBoard service worker — Web Push receiver, and the keeper of the document
   engines' binaries. No app asset is cached (the app is cache-busted server-side
   and must never be served stale — see CLAUDE.md). It renders push notifications
   when the tab is closed, focuses the app on click, and keeps the WebAssembly and
   packed fonts of the Office editors: their names carry their content's hash, so
   a kept one can't be stale, and the gateway forbids the browser's own cache, so
   each Word, Excel or PowerPoint file would fetch megabytes again. (The Hangul
   engine keeps its own, rhwpWasm.ts.) */

const ENGINES = 'agentboard-engines-v1'
const ENGINES_KEPT = 600
const ENGINE_FILE = /^\/(?:rhwp-studio\/)?assets\/(?!rhwp_bg-)[^/]+-[A-Za-z0-9_-]{8}\.(?:wasm|zst)$/

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || !ENGINE_FILE.test(url.pathname)) return
  event.respondWith((async () => {
    const cache = await caches.open(ENGINES)
    const hit = await cache.match(url.pathname)
    if (hit) return hit
    const res = await fetch(req)
    if (res.ok) {
      await cache.put(url.pathname, res.clone())
      const keys = await cache.keys()
      for (const old of keys.slice(0, Math.max(0, keys.length - ENGINES_KEPT))) await cache.delete(old)
    }
    return res
  })())
})

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data ? event.data.json() : {} } catch (_) { data = {} }
  const title = data.title || 'AgentBoard'
  const options = {
    body: data.body || '',
    tag: data.tag || 'agentboard',        // same tag replaces the previous notif for that session
    renotify: true,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: data.url || '/' },
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of all) {
      // Reuse an open tab: focus it and tell the app which session to open.
      if ('focus' in client) {
        await client.focus()
        client.postMessage({ type: 'open-session', url })
        return
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url)
  })())
})
