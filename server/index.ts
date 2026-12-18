// Tungsten server: serves the built PWA and a small JSON API over the vault.
// No dependencies beyond Node itself; run it with `node server/index.ts`.
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { Auth } from './auth.ts'
import { Vault, HttpError, cleanPath, isMarkdown } from './vault.ts'

const PORT = Number(process.env.PORT ?? 8740)
const HOST = process.env.HOST ?? '127.0.0.1'
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? './data')
const DIST_DIR = path.resolve(process.env.DIST_DIR ?? fileURLToPath(new URL('../dist', import.meta.url)))
const PASSWORD = process.env.TUNGSTEN_PASSWORD

if (!PASSWORD) {
  console.error('TUNGSTEN_PASSWORD is not set. Put it in .env (see .env.example).')
  process.exit(1)
}

fs.mkdirSync(DATA_DIR, { recursive: true })
const auth = new Auth(PASSWORD, Auth.loadSecret(DATA_DIR))
const vault = new Vault(DATA_DIR)
await vault.init()
const bootId = crypto.randomBytes(4).toString('hex')

// ── settings ─────────────────────────────────────────────────────────────────

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json')
const DEFAULT_SETTINGS = {
  dailyFolder: 'Daily',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: 'Templates/Daily.md',
  templatesFolder: 'Templates',
  attachmentsFolder: 'attachments',
  newNoteFolder: '',
}
type Settings = typeof DEFAULT_SETTINGS
let settings: Settings = { ...DEFAULT_SETTINGS }
try {
  settings = { ...DEFAULT_SETTINGS, ...pickSettings(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'))) }
} catch {}

function pickSettings(input: unknown): Partial<Settings> {
  const out: Partial<Settings> = {}
  if (!input || typeof input !== 'object') return out
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const v = (input as Record<string, unknown>)[key]
    if (typeof v === 'string' && v.length < 300) out[key] = v.trim().replace(/^\/+|\/+$/g, '')
  }
  return out
}

// ── http helpers ─────────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff2': 'font/woff2',
}
const mimeOf = (p: string) => MIME[path.extname(p).toLowerCase()] ?? 'application/octet-stream'
const compressible = (type: string) => /^(text\/|application\/(json|manifest\+json)|image\/svg)/.test(type)

function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: string | Buffer, type: string, headers: Record<string, string> = {}) {
  let buf = typeof body === 'string' ? Buffer.from(body) : body
  if (buf.length > 1024 && compressible(type) && /\bgzip\b/.test(String(req.headers['accept-encoding']))) {
    buf = zlib.gzipSync(buf)
    headers['Content-Encoding'] = 'gzip'
  }
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': buf.length, Vary: 'Accept-Encoding', ...headers })
  res.end(req.method === 'HEAD' ? undefined : buf)
}

const json = (req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
  send(req, res, status, JSON.stringify(body), 'application/json', { 'Cache-Control': 'no-store', ...headers })

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        reject(new HttpError(413, 'too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req: http.IncomingMessage, limit = 20 * 1024 * 1024): Promise<Record<string, unknown>> {
  try {
    const v = JSON.parse((await readBody(req, limit)).toString('utf8'))
    if (v && typeof v === 'object') return v
  } catch (e) {
    if (e instanceof HttpError) throw e
  }
  throw new HttpError(400, 'invalid JSON')
}

const clientIp = (req: http.IncomingMessage) =>
  String(req.headers['cf-connecting-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0] ?? '').trim() ||
  req.socket.remoteAddress ||
  '?'

const isHttps = (req: http.IncomingMessage) => req.headers['x-forwarded-proto'] === 'https' || 'encrypted' in req.socket

// ── API ──────────────────────────────────────────────────────────────────────

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const route = `${req.method} ${url.pathname}`
  const mutating = req.method !== 'GET' && req.method !== 'HEAD'
  // A custom header can't be sent cross-site without a CORS preflight, which
  // this server never grants, so it doubles as CSRF protection.
  if (mutating && req.headers['x-tungsten'] !== '1') throw new HttpError(403, 'missing X-Tungsten header')

  if (route === 'POST /api/login') {
    const ip = clientIp(req)
    const wait = auth.lockedFor(ip)
    if (wait) return json(req, res, 429, { error: `Too many attempts. Try again in ${wait}s.` })
    const { password } = await readJson(req, 4096)
    if (typeof password === 'string' && auth.checkPassword(password)) {
      auth.recordSuccess(ip)
      return json(req, res, 200, { ok: true }, { 'Set-Cookie': auth.cookie(isHttps(req)) })
    }
    auth.recordFailure(ip)
    await new Promise((r) => setTimeout(r, 400))
    return json(req, res, 401, { error: 'Wrong password' })
  }
  if (route === 'POST /api/logout') return json(req, res, 200, { ok: true }, { 'Set-Cookie': auth.clearCookie() })

  if (!auth.isAuthed(req)) return json(req, res, 401, { error: 'unauthorized' })
  const origin = String(req.headers['x-client-id'] ?? '')
  const q = (k: string) => url.searchParams.get(k)

  switch (route) {
    case 'GET /api/session':
      return json(req, res, 200, { ok: true })

    case 'GET /api/vault': {
      const etag = `"${bootId}-${vault.version}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' })
        return res.end()
      }
      return json(req, res, 200, { ...vault.snapshot(), settings }, { ETag: etag, 'Cache-Control': 'private, no-cache' })
    }

    case 'GET /api/file': {
      const rel = cleanPath(q('path'))
      const meta = vault.get(rel)
      if (!meta) throw new HttpError(404, 'not found')
      const etag = `"${meta.hash}"`
      const type = mimeOf(rel)
      const headers: Record<string, string> = {
        ETag: etag,
        'Cache-Control': 'private, no-cache',
        // Uploaded files are untrusted: never let one run script on this origin.
        'Content-Security-Policy': type === 'application/pdf' ? "default-src 'none'" : "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Content-Disposition': /^(image|audio|video|text)\/|pdf/.test(type) ? 'inline' : 'attachment',
      }
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers)
        return res.end()
      }
      return send(req, res, 200, await fsp.readFile(vault.abs(rel)), type, headers)
    }

    case 'PUT /api/note': {
      const body = await readJson(req)
      const rel = cleanPath(body.path)
      if (typeof body.content !== 'string') throw new HttpError(400, 'content required')
      const base = body.baseHash === null ? null : typeof body.baseHash === 'string' ? body.baseHash : undefined
      const file = await vault.writeNote(rel, body.content, base, origin, body.snapshot === true)
      return json(req, res, 200, { path: file.path, hash: file.hash, mtime: file.mtime, size: file.size })
    }

    case 'PUT /api/upload': {
      const rel = cleanPath(q('path'))
      if (isMarkdown(rel)) throw new HttpError(400, 'use /api/note for notes')
      const file = await vault.upload(rel, await readBody(req, 100 * 1024 * 1024), origin)
      return json(req, res, 200, { path: file.path })
    }

    case 'POST /api/rename': {
      const body = await readJson(req, 8192)
      await vault.rename(cleanPath(body.from), cleanPath(body.to), origin)
      return json(req, res, 200, { ok: true })
    }

    case 'POST /api/delete': {
      const body = await readJson(req, 8192)
      await vault.remove(cleanPath(body.path), origin)
      return json(req, res, 200, { ok: true })
    }

    case 'POST /api/folder': {
      const body = await readJson(req, 8192)
      await vault.mkdir(cleanPath(body.path), origin)
      return json(req, res, 200, { ok: true })
    }

    case 'GET /api/history':
      return json(req, res, 200, await vault.historyList(cleanPath(q('path'))))

    case 'GET /api/history/version':
      return json(req, res, 200, { content: await vault.historyRead(cleanPath(q('path')), String(q('id'))) })

    case 'PUT /api/settings': {
      settings = { ...settings, ...pickSettings(await readJson(req, 8192)) }
      await fsp.writeFile(SETTINGS_FILE, JSON.stringify(settings, null, 2))
      vault.broadcast({ type: 'settings', settings, origin })
      return json(req, res, 200, settings)
    }

    case 'GET /api/events': {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write('retry: 3000\n: connected\n\n')
      const off = vault.subscribe((e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
      req.on('close', () => {
        off()
        clearInterval(ping)
      })
      return
    }
  }
  throw new HttpError(404, 'no such endpoint')
}

// ── static files (the built frontend) ────────────────────────────────────────

const gzCache = new Map<string, { mtime: number; gz: Buffer }>()

async function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
  let rel = decodeURIComponent(pathname).replace(/^\/+/, '')
  if (rel.includes('..') || rel.includes('\0')) throw new HttpError(400, 'bad path')
  let file = path.join(DIST_DIR, rel || 'index.html')
  let st = await fsp.stat(file).catch(() => null)
  if (!st?.isFile()) {
    // Unknown extensionless paths fall back to the app shell.
    if (path.extname(rel)) throw new HttpError(404, 'not found')
    rel = 'index.html'
    file = path.join(DIST_DIR, rel)
    st = await fsp.stat(file).catch(() => null)
    if (!st) throw new HttpError(404, 'frontend not built: run `npm run build`')
  }
  const type = mimeOf(file)
  const headers: Record<string, string> = {
    'Cache-Control': rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    Vary: 'Accept-Encoding',
  }
  if (type.startsWith('text/html')) {
    headers['Content-Security-Policy'] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
  }
  let body: Buffer = await fsp.readFile(file)
  if (compressible(type) && body.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding']))) {
    const cached = gzCache.get(file)
    if (cached?.mtime === st.mtimeMs) body = cached.gz
    else {
      body = zlib.gzipSync(body, { level: 9 })
      gzCache.set(file, { mtime: st.mtimeMs, gz: body })
    }
    headers['Content-Encoding'] = 'gzip'
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, ...headers })
  res.end(req.method === 'HEAD' ? undefined : body)
}

// ── server ───────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  try {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/health') return send(req, res, 200, 'ok', 'text/plain')
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed')
    await serveStatic(req, res, url.pathname)
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500
    if (status === 500) console.error(err)
    if (res.headersSent) return void res.end()
    const body = err instanceof HttpError && err.body ? { error: err.message, ...(err.body as object) } : { error: status === 500 ? 'server error' : (err as Error).message }
    json(req, res, status, body)
  }
})

server.listen(PORT, HOST, () => console.log(`tungsten: listening on http://${HOST}:${PORT}`))

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close()
    server.closeAllConnections()
    process.exit(0)
  })
}
