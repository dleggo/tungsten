// Single-password auth: one shared password from the environment, and an
// HMAC-signed session cookie. Changing the password invalidates every session,
// because the signing key is derived from it.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { IncomingMessage } from 'node:http'

const COOKIE = 'tungsten_session'
const SESSION_DAYS = 90
const MAX_FAILS = 5

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest()

export class Auth {
  private passwordDigest: Buffer
  private key: Buffer
  // Failed logins per client address, for a lockout that doubles each time.
  private fails = new Map<string, { count: number; until: number }>()

  constructor(password: string, secret: string) {
    this.passwordDigest = sha256(password)
    this.key = crypto.createHmac('sha256', secret).update('session:' + password).digest()
  }

  /** Session secret: SESSION_SECRET if set, else a random one kept in the data dir. */
  static loadSecret(dataDir: string): string {
    if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET
    const file = path.join(dataDir, '.session-secret')
    try {
      return fs.readFileSync(file, 'utf8').trim()
    } catch {
      const secret = crypto.randomBytes(32).toString('hex')
      fs.writeFileSync(file, secret, { mode: 0o600 })
      return secret
    }
  }

  private sign(payload: string) {
    return crypto.createHmac('sha256', this.key).update(payload).digest('base64url')
  }

  checkPassword(attempt: string) {
    return crypto.timingSafeEqual(sha256(attempt), this.passwordDigest)
  }

  /** Seconds until this client may try again, or 0. */
  lockedFor(ip: string) {
    const f = this.fails.get(ip)
    return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0
  }

  recordFailure(ip: string) {
    const f = this.fails.get(ip) ?? { count: 0, until: 0 }
    f.count++
    if (f.count >= MAX_FAILS) f.until = Date.now() + Math.min(30_000 * 2 ** (f.count - MAX_FAILS), 15 * 60_000)
    this.fails.set(ip, f)
  }

  recordSuccess(ip: string) {
    this.fails.delete(ip)
  }

  cookie(secure: boolean) {
    const exp = Date.now() + SESSION_DAYS * 86400_000
    const token = `${exp}.${this.sign(String(exp))}`
    return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`
  }

  clearCookie() {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
  }

  isAuthed(req: IncomingMessage) {
    const token = parseCookies(req.headers.cookie)[COOKIE]
    if (!token) return false
    const [exp, sig] = token.split('.')
    if (!exp || !sig || Number(exp) < Date.now()) return false
    const expected = Buffer.from(this.sign(exp))
    const given = Buffer.from(sig)
    return expected.length === given.length && crypto.timingSafeEqual(expected, given)
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}
