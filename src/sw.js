// Offline support. The app shell is precached at install; the vault and its
// files are cached as they're fetched, so the last copy this device saw can
// still be read with no connection. Everything cached from the API is
// ciphertext; only the app on this device can decrypt it. Writes are never cached.
// Built into dist/sw.js by vite.config.ts, which fills in the values below.
const VERSION = '__VERSION__'
const PRECACHE = __PRECACHE__
const API = __API__ || self.location.origin
const SHELL = 'tungsten-shell-' + VERSION
const DATA = 'tungsten-data-v2'

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  )
})

// Drop every other cache, including 'tungsten-data' from before end-to-end
// encryption, which held notes in plain text.
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== DATA).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))

/** Answer from the data cache, flagged so the app knows it's offline. */
async function cached(req) {
  const hit = await caches.match(req, { cacheName: DATA, ignoreVary: true })
  if (!hit) return null
  const headers = new Headers(hit.headers)
  headers.set('X-From-Cache', '1')
  return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers })
}

async function networkFirst(req) {
  try {
    const res = await Promise.race([fetch(req), timeout(8000)])
    if (res.ok) {
      const copy = res.clone()
      caches.open(DATA).then((c) => c.put(req, copy))
      return res
    }
    // 502/530 from the tunnel means the server is down: use the copy if there is one.
    if (res.status >= 500) return (await cached(req)) ?? res
    return res
  } catch {
    return (await cached(req)) ?? new Response(JSON.stringify({ error: 'offline' }), { status: 503, headers: { 'Content-Type': 'application/json', 'X-From-Cache': '1' } })
  }
}

/** Attachments never change (a new upload gets a new id), so a cached copy is always right. */
async function blobFirst(req) {
  const hit = await caches.match(req, { cacheName: DATA, ignoreVary: true })
  if (hit) return hit
  const res = await fetch(req)
  if (res.ok) {
    const copy = res.clone()
    caches.open(DATA).then((c) => c.put(req, copy))
  }
  return res
}

async function cacheFirst(req) {
  const hit = await caches.match(req)
  if (hit) return hit
  const res = await fetch(req)
  if (res.ok) {
    const copy = res.clone()
    caches.open(SHELL).then((c) => c.put(req, copy))
  }
  return res
}

async function page(req) {
  try {
    const res = await Promise.race([fetch(req), timeout(6000)])
    if (res.ok) return res
    return (await caches.match('/', { cacheName: SHELL })) ?? res
  } catch {
    return (await caches.match('/', { cacheName: SHELL })) ?? Response.error()
  }
}

/** Cache every image in the vault ahead of time, so notes read offline aren't missing pictures. */
async function warm(urls, headers) {
  const cache = await caches.open(DATA)
  const keep = new Set(urls)
  for (const req of await cache.keys()) if (new URL(req.url).pathname.startsWith('/api/blobs/') && !keep.has(req.url)) await cache.delete(req)
  for (const url of keep) {
    if (await cache.match(url, { ignoreVary: true })) continue
    try {
      const res = await fetch(url, { headers })
      if (res.ok) await cache.put(url, res)
    } catch {
      return // offline again; try next time
    }
  }
}

self.addEventListener('message', (e) => {
  if (e.data?.type === 'warm') e.waitUntil(warm(e.data.urls, e.data.headers))
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin === new URL(API).origin) {
    if (url.pathname === '/api/items') return e.respondWith(networkFirst(req))
    if (url.pathname.startsWith('/api/blobs/')) return e.respondWith(blobFirst(req))
    if (url.pathname.startsWith('/api/')) return // live data only: events, history, account
  }
  if (url.origin !== self.location.origin) return
  if (req.mode === 'navigate') return e.respondWith(page(req))
  e.respondWith(cacheFirst(req))
})
