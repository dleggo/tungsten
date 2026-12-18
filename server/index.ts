// Tungsten server: accounts and end-to-end encrypted storage behind a small
// JSON API (see PROTOCOL.md). It never receives a password or a key, and it
// doesn't serve the web app: that's hosted separately (a Cloudflare Worker),
// so a compromised server can't hand your browser code that steals keys.
// No dependencies beyond Node itself; run it with `node server/index.ts`.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { Accounts, cleanCredentials, cleanUsername, publicUser, type User } from './accounts.ts'
import { HttpError, json, readBody, readJson, send } from './http.ts'
import { MAX_BLOB, Stores } from './store.ts'

const PORT = Number(process.env.PORT ?? 8740)
const HOST = process.env.HOST ?? '127.0.0.1'
const DATA_DIR = path.resolve(process.env.DATA_DIR ?? './data')
// Where the web app is served from: the only origins a browser may call us from.
const ORIGINS = (process.env.TUNGSTEN_CLIENT_ORIGIN ?? '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)

fs.mkdirSync(DATA_DIR, { recursive: true })
const accounts = new Accounts(DATA_DIR)
const stores = new Stores(DATA_DIR)

if (accounts.setupCode)
  console.log(`tungsten: no accounts yet. Open the app and create the first (admin) account with this setup code:\n\n    ${accounts.setupCode}\n`)
if (fs.existsSync(path.join(DATA_DIR, 'vault')))
  console.warn(
    'tungsten: data/vault holds notes from before end-to-end encryption, in plain text. ' +
      'Import them in the app (Settings → Import a folder), then delete data/vault, data/history and data/settings.json.',
  )
if (!ORIGINS.length) console.warn('tungsten: TUNGSTEN_CLIENT_ORIGIN is not set, so only a same-origin app (the dev proxy) can reach the API.')

const clientIp = (req: http.IncomingMessage) =>
  String(req.headers['cf-connecting-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0] ?? '').trim() ||
  req.socket.remoteAddress ||
  '?'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const DEACTIVATED =
  'This account has been deactivated, so its notes are read-only. Everything is still here, and you can export it from Settings.'

// ── API ──────────────────────────────────────────────────────────────────────

async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const route = `${req.method} ${url.pathname}`
  const ip = clientIp(req)
  const throttle = () => {
    const wait = accounts.lockedFor(ip)
    if (wait) throw new HttpError(429, `Too many attempts. Try again in ${wait}s.`)
  }
  const ok = (body: unknown, headers?: Record<string, string>) => json(req, res, 200, body, headers)

  // ── signed out ─────────────────────────────────────────────────────────────
  switch (route) {
    case 'GET /api/config':
      return ok({ protocol: 1, setup: !accounts.hasUsers })

    case 'POST /api/prelogin': {
      const body = await readJson(req)
      return ok({ kdf: accounts.kdfFor(cleanUsername(body.username)) })
    }

    case 'POST /api/invite/check': {
      throttle()
      const invite = accounts.checkInvite((await readJson(req)).invite)
      if (!invite) {
        accounts.failed(ip)
        throw new HttpError(404, 'This invite link has expired or was already used. Ask for a new one.')
      }
      return ok({ label: invite.label, expires: invite.expires })
    }

    case 'POST /api/register': {
      throttle()
      const body = await readJson(req)
      let user: User
      try {
        user = accounts.register(body)
      } catch (e) {
        if (e instanceof HttpError && e.status === 403) accounts.failed(ip)
        throw e
      }
      accounts.succeeded(ip)
      console.log(`tungsten: account "${user.username}" created${user.admin ? ' (admin)' : ''}`)
      return ok({ token: accounts.createSession(user), user: publicUser(user) })
    }

    case 'POST /api/login': {
      throttle()
      const body = await readJson(req)
      const user = accounts.login(cleanUsername(body.username), body.auth)
      if (!user) {
        accounts.failed(ip)
        await sleep(400)
        throw new HttpError(401, 'Wrong username or password.')
      }
      accounts.succeeded(ip)
      return ok({ token: accounts.createSession(user), user: publicUser(user), wrappedKey: user.wrappedKey })
    }

    case 'POST /api/recover/start':
    case 'POST /api/recover/finish': {
      throttle()
      const body = await readJson(req)
      const user = accounts.recoveryCheck(cleanUsername(body.username), body.recoveryAuth)
      if (!user) {
        accounts.failed(ip)
        await sleep(400)
        throw new HttpError(401, 'That recovery key doesn’t match that username.')
      }
      if (route === 'POST /api/recover/start') return ok({ wrappedKey: user.recovery.wrappedKey })
      accounts.setPassword(user, cleanCredentials(body))
      accounts.succeeded(ip)
      return ok({ token: accounts.createSession(user), user: publicUser(user) })
    }
  }

  // ── signed in ──────────────────────────────────────────────────────────────
  const authz = String(req.headers.authorization ?? '')
  const who = accounts.fromToken(authz.startsWith('Bearer ') ? authz.slice(7) : undefined)
  if (!who) throw new HttpError(401, 'unauthorized')
  const { user, session } = who
  const origin = String(req.headers['x-client-id'] ?? '').slice(0, 64) || undefined
  const writable = () => {
    if (!user.active) throw new HttpError(403, DEACTIVATED, { deactivated: true })
  }
  const store = await stores.get(user.id)

  switch (route) {
    case 'POST /api/logout':
      accounts.endSession(session)
      return ok({ ok: true })

    case 'GET /api/me':
      return ok({ user: publicUser(user), kdf: user.kdf, wrappedKey: user.wrappedKey })

    case 'POST /api/account/password': {
      throttle()
      const body = await readJson(req)
      if (!accounts.login(user.username, body.currentAuth)) {
        accounts.failed(ip)
        throw new HttpError(403, 'Your current password isn’t right.')
      }
      accounts.setPassword(user, cleanCredentials(body), session)
      return ok({ ok: true })
    }

    case 'GET /api/items': {
      const etag = `"${user.id}-${store.version}"`
      const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Authorization' }
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, headers)
        return res.end()
      }
      return ok(store.list(), headers)
    }

    case 'POST /api/batch': {
      writable()
      const body = await readJson(req, 64 * 1024 * 1024)
      return ok(await store.batch(body.ops, origin))
    }

    case 'GET /api/trash':
      return ok(await store.trash())

    case 'GET /api/events': {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write('retry: 3000\n: connected\n\n')
      const off = store.subscribe((e) => res.write(`data: ${JSON.stringify(e)}\n\n`))
      // A signed-out session (logout, password change elsewhere) loses its stream.
      const ping = setInterval(() => (accounts.sessionValid(session) ? res.write(': ping\n\n') : res.end()), 25_000)
      req.on('close', () => {
        off()
        clearInterval(ping)
      })
      return
    }
  }

  let m: RegExpExecArray | null
  if (req.method === 'GET' && (m = /^\/api\/items\/([^/]+)\/history$/.exec(url.pathname))) return ok(await store.history(m[1]))
  if (req.method === 'GET' && (m = /^\/api\/items\/([^/]+)\/versions\/(\d+)$/.exec(url.pathname)))
    return ok({ data: (await store.readVersion(m[1], Number(m[2]))).toString('base64url') })
  if ((m = /^\/api\/blobs\/([^/]+)$/.exec(url.pathname))) {
    if (req.method === 'PUT') {
      writable()
      await store.putBlob(m[1], await readBody(req, MAX_BLOB + 1024))
      return ok({ ok: true })
    }
    if (req.method === 'GET') {
      const file = store.blobPath(m[1])
      const st = await fs.promises.stat(file).catch(() => null)
      if (!st) throw new HttpError(404, 'not found')
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'private, max-age=31536000, immutable' })
      return void fs.createReadStream(file).pipe(res)
    }
  }

  // ── admins: invite people, deactivate or reactivate them, make admins ─────
  if (url.pathname.startsWith('/api/admin/')) {
    if (!user.admin || !user.active) throw new HttpError(403, 'Only admins can do that.')
    const withUsage = async (u: User) => ({ ...publicUser(u), usage: (await stores.get(u.id)).bytes })
    if (route === 'GET /api/admin/users') return ok(await Promise.all(accounts.allUsers().map(withUsage)))
    if (route === 'GET /api/admin/invites') return ok(accounts.listInvites())
    if (route === 'POST /api/admin/invites') return ok(accounts.createInvite(user, (await readJson(req)).label))
    if (req.method === 'DELETE' && (m = /^\/api\/admin\/invites\/([\w-]+)$/.exec(url.pathname))) {
      accounts.revokeInvite(m[1])
      return ok({ ok: true })
    }
    if (req.method === 'PATCH' && (m = /^\/api\/admin\/users\/([\w-]+)$/.exec(url.pathname))) {
      const target = accounts.byId(m[1])
      if (!target) throw new HttpError(404, 'no such user')
      accounts.update(user, target, await readJson(req))
      console.log(`tungsten: ${user.username} set ${target.username} to ${target.active ? 'active' : 'deactivated'}${target.admin ? ', admin' : ''}`)
      // Their open devices switch to read-only (or back) right away.
      ;(await stores.get(target.id)).broadcast({ type: 'account', user: publicUser(target) })
      return ok(await withUsage(target))
    }
  }
  throw new HttpError(404, 'no such endpoint')
}

// ── server ───────────────────────────────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  const origin = req.headers.origin
  const allowed = !!origin && ORIGINS.includes(origin)
  if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
  }
  try {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (req.method === 'OPTIONS') {
      if (!allowed) throw new HttpError(403, 'origin not allowed')
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Client-Id',
        'Access-Control-Max-Age': '86400',
      })
      return res.end()
    }
    if (url.pathname === '/health') return send(req, res, 200, 'ok', 'text/plain')
    if (url.pathname.startsWith('/api/')) return await api(req, res, url)
    if (url.pathname === '/')
      return send(req, res, 200, `Tungsten API server.${ORIGINS[0] ? ` The app is at ${ORIGINS[0]}` : ''}\n`, 'text/plain; charset=utf-8')
    throw new HttpError(404, 'not found')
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
    accounts.flush()
    server.close()
    server.closeAllConnections()
    process.exit(0)
  })
}
