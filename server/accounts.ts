// Accounts, invites and sessions.
//
// The server never sees a password or a vault key. At sign-up the client sends
// a login key (derived from the password with Argon2id, then HKDF) and the
// vault key encrypted under a different key from the same derivation, plus the
// same pair for its recovery key. The server stores a hash of each login key
// and hands the encrypted vault key back once the matching login key is shown.
//
//   <data>/accounts.json   users and pending invites
//   <data>/sessions.json   hashes of live session tokens
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { HttpError } from './http.ts'

export type Kdf = { alg: 'argon2id'; salt: string; m: number; t: number; p: number }
export type User = {
  id: string
  username: string
  admin: boolean
  active: boolean
  created: number
  kdf: Kdf
  /** scrypt hash of the client's login key. */
  auth: string
  /** The vault key, sealed with the password-derived key. Opaque to us. */
  wrappedKey: string
  /** The same for the recovery key. */
  recovery: { auth: string; wrappedKey: string }
}
export type Invite = { id: string; hash: string; label: string; by: string; created: number; expires: number }
type Session = { uid: string; created: number; expires: number }

/** What a user may know about an account (theirs, or anyone's if they're an admin). */
export type PublicUser = Pick<User, 'id' | 'username' | 'admin' | 'active' | 'created'>
export const publicUser = (u: User): PublicUser => ({ id: u.id, username: u.username, admin: u.admin, active: u.active, created: u.created })

const SESSION_DAYS = 90
const INVITE_DAYS = 7
const MAX_FAILS = 5
// Clients refuse weaker settings too; this just keeps junk out of the file.
const KDF_MIN = { m: 64 * 1024, t: 3, p: 1 }
const KDF_MAX = { m: 1024 * 1024, t: 20, p: 8 }
export const DEFAULT_KDF = { alg: 'argon2id' as const, m: 64 * 1024, t: 3, p: 1 }

const b64 = (buf: Buffer) => buf.toString('base64url')
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('base64url')
const randomId = (bytes = 12) => b64(crypto.randomBytes(bytes))

/** A base64url string that decodes to exactly `len` bytes (or at least `len` if `atLeast`). */
function bytesField(v: unknown, name: string, len: number, atLeast = false): string {
  if (typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v)) {
    const n = Buffer.from(v, 'base64url').length
    if (atLeast ? n >= len && n <= 1024 : n === len) return v
  }
  throw new HttpError(400, `invalid ${name}`)
}

export function cleanUsername(v: unknown): string {
  const u = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(u)) throw new HttpError(400, 'Usernames are 1–32 letters, digits, dots, dashes or underscores.')
  return u
}

export function cleanKdf(v: unknown): Kdf {
  const k = (v ?? {}) as Record<string, unknown>
  const int = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) ? x : NaN)
  const m = int(k.m), t = int(k.t), p = int(k.p)
  if (k.alg !== 'argon2id' || !(m >= KDF_MIN.m && m <= KDF_MAX.m) || !(t >= KDF_MIN.t && t <= KDF_MAX.t) || !(p >= KDF_MIN.p && p <= KDF_MAX.p))
    throw new HttpError(400, 'invalid key derivation settings')
  return { alg: 'argon2id', salt: bytesField(k.salt, 'salt', 16, true), m, t, p }
}

/** The key material a client sends when it sets or resets a password. */
export function cleanCredentials(body: Record<string, unknown>) {
  return { kdf: cleanKdf(body.kdf), auth: bytesField(body.auth, 'login key', 32), wrappedKey: bytesField(body.wrappedKey, 'wrapped key', 60) }
}

function hashKey(key: string): string {
  const salt = crypto.randomBytes(16)
  return `scrypt$${b64(salt)}$${b64(crypto.scryptSync(Buffer.from(key, 'base64url'), salt, 32))}`
}

function checkKey(key: unknown, stored: string): boolean {
  if (typeof key !== 'string') return false
  const [, salt, hash] = stored.split('$')
  const want = Buffer.from(hash, 'base64url')
  const got = crypto.scryptSync(Buffer.from(key, 'base64url'), Buffer.from(salt, 'base64url'), 32)
  return crypto.timingSafeEqual(want, got)
}

function writeJson(file: string, data: unknown) {
  const tmp = `${file}.${randomId(4)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export class Accounts {
  private file: string
  private sessionsFile: string
  private users: User[] = []
  private invites: Invite[] = []
  private sessions = new Map<string, Session>()
  private fails = new Map<string, { count: number; until: number }>()
  private secret: Buffer
  private sessionsDirty: NodeJS.Timeout | undefined
  /** Needed to create the first account; only exists while there are none. */
  setupCode: string | null = null

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'accounts.json')
    this.sessionsFile = path.join(dataDir, 'sessions.json')
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      this.users = data.users ?? []
      this.invites = data.invites ?? []
    } catch {}
    try {
      for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(this.sessionsFile, 'utf8')))) this.sessions.set(k, v as Session)
    } catch {}
    const secretFile = path.join(dataDir, '.server-secret')
    try {
      this.secret = Buffer.from(fs.readFileSync(secretFile, 'utf8').trim(), 'hex')
    } catch {
      this.secret = crypto.randomBytes(32)
      fs.writeFileSync(secretFile, this.secret.toString('hex'), { mode: 0o600 })
    }
    if (!this.users.length) {
      // 80 bits, in groups a person can read off a log and type.
      const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
      const chars = [...crypto.randomBytes(16)].map((b) => alphabet[b % alphabet.length]).join('')
      this.setupCode = chars.match(/.{4}/g)!.join('-')
    }
  }

  private save() {
    writeJson(this.file, { users: this.users, invites: this.invites })
  }

  private saveSessionsSoon() {
    clearTimeout(this.sessionsDirty)
    this.sessionsDirty = setTimeout(() => writeJson(this.sessionsFile, Object.fromEntries(this.sessions)), 1000)
  }

  get hasUsers() {
    return this.users.length > 0
  }

  byId(id: string) {
    return this.users.find((u) => u.id === id)
  }

  private byName(username: string) {
    return this.users.find((u) => u.username === username)
  }

  allUsers() {
    return this.users
  }

  // ── signing in ─────────────────────────────────────────────────────────────

  /**
   * The settings a client needs to derive a user's keys. Unknown usernames get
   * settings too (with a salt that's stable per name), so this can't be used
   * to find out who has an account.
   */
  kdfFor(username: string): Kdf {
    const u = this.byName(username)
    if (u) return u.kdf
    const salt = crypto.createHmac('sha256', this.secret).update('salt:' + username).digest().subarray(0, 16)
    return { ...DEFAULT_KDF, salt: b64(salt) }
  }

  /** Seconds until this client may try again, or 0. */
  lockedFor(ip: string) {
    const f = this.fails.get(ip)
    return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0
  }

  failed(ip: string) {
    const f = this.fails.get(ip) ?? { count: 0, until: 0 }
    f.count++
    if (f.count >= MAX_FAILS) f.until = Date.now() + Math.min(30_000 * 2 ** (f.count - MAX_FAILS), 15 * 60_000)
    this.fails.set(ip, f)
  }

  succeeded(ip: string) {
    this.fails.delete(ip)
  }

  login(username: string, auth: unknown): User | null {
    const u = this.byName(username)
    // Hash something either way, so a missing user takes as long as a wrong key.
    const ok = checkKey(auth, u?.auth ?? hashKey(b64(crypto.randomBytes(32))))
    return ok && u ? u : null
  }

  recoveryCheck(username: string, auth: unknown): User | null {
    const u = this.byName(username)
    const ok = checkKey(auth, u?.recovery.auth ?? hashKey(b64(crypto.randomBytes(32))))
    return ok && u ? u : null
  }

  // ── creating accounts ──────────────────────────────────────────────────────

  checkInvite(token: unknown): Invite | null {
    if (typeof token !== 'string' || !token) return null
    const hash = sha256(token)
    const inv = this.invites.find((i) => i.hash === hash)
    return inv && inv.expires > Date.now() ? inv : null
  }

  /** Create an account from a setup code (the first one, an admin) or an invite. */
  register(body: Record<string, unknown>): User {
    let invite: Invite | null = null
    if (this.setupCode) {
      const given = typeof body.setupCode === 'string' ? body.setupCode.trim().toUpperCase().replace(/[\s-]/g, '') : ''
      if (given !== this.setupCode.replace(/-/g, '')) throw new HttpError(403, 'That setup code isn’t right. It’s printed in the server’s log.')
    } else {
      invite = this.checkInvite(body.invite)
      if (!invite) throw new HttpError(403, 'This invite link has expired or was already used. Ask for a new one.')
    }
    const username = cleanUsername(body.username)
    if (this.byName(username)) throw new HttpError(409, 'That username is taken.')
    const cred = cleanCredentials(body)
    const rec = (body.recovery ?? {}) as Record<string, unknown>
    const user: User = {
      id: randomId(9),
      username,
      admin: !!this.setupCode,
      active: true,
      created: Date.now(),
      kdf: cred.kdf,
      auth: hashKey(cred.auth),
      wrappedKey: cred.wrappedKey,
      recovery: { auth: hashKey(bytesField(rec.auth, 'recovery key', 32)), wrappedKey: bytesField(rec.wrappedKey, 'wrapped recovery key', 60) },
    }
    this.users.push(user)
    if (invite) this.invites = this.invites.filter((i) => i !== invite)
    this.setupCode = null
    this.save()
    return user
  }

  /** New password for a user: new login key and newly wrapped vault key. Signs out other sessions. */
  setPassword(user: User, cred: ReturnType<typeof cleanCredentials>, keepSession?: string) {
    user.kdf = cred.kdf
    user.auth = hashKey(cred.auth)
    user.wrappedKey = cred.wrappedKey
    this.save()
    for (const [hash, s] of this.sessions) if (s.uid === user.id && hash !== keepSession) this.sessions.delete(hash)
    this.saveSessionsSoon()
  }

  // ── sessions ───────────────────────────────────────────────────────────────

  createSession(user: User): string {
    const token = randomId(32)
    const now = Date.now()
    this.sessions.set(sha256(token), { uid: user.id, created: now, expires: now + SESSION_DAYS * 86400_000 })
    this.saveSessionsSoon()
    return token
  }

  /** The user behind a bearer token, and the session's key (for signing it out). */
  fromToken(token: string | undefined): { user: User; session: string } | null {
    if (!token) return null
    const key = sha256(token)
    const s = this.sessions.get(key)
    if (!s) return null
    const now = Date.now()
    if (s.expires < now) {
      this.sessions.delete(key)
      this.saveSessionsSoon()
      return null
    }
    // Sliding expiry: a device in use stays signed in.
    if (s.expires - now < (SESSION_DAYS - 7) * 86400_000) {
      s.expires = now + SESSION_DAYS * 86400_000
      this.saveSessionsSoon()
    }
    const user = this.byId(s.uid)
    return user ? { user, session: key } : null
  }

  sessionValid(key: string) {
    const s = this.sessions.get(key)
    return !!s && s.expires > Date.now()
  }

  endSession(key: string) {
    this.sessions.delete(key)
    this.saveSessionsSoon()
  }

  flush() {
    if (this.sessionsDirty) {
      clearTimeout(this.sessionsDirty)
      writeJson(this.sessionsFile, Object.fromEntries(this.sessions))
    }
  }

  // ── admin ──────────────────────────────────────────────────────────────────

  listInvites() {
    const now = Date.now()
    const before = this.invites.length
    this.invites = this.invites.filter((i) => i.expires > now)
    if (this.invites.length !== before) this.save()
    return this.invites.map(({ hash: _, ...i }) => ({ ...i, byName: this.byId(i.by)?.username ?? '?' }))
  }

  createInvite(by: User, label: unknown) {
    const token = randomId(24)
    const now = Date.now()
    const invite: Invite = {
      id: randomId(6),
      hash: sha256(token),
      label: typeof label === 'string' ? label.trim().slice(0, 80) : '',
      by: by.id,
      created: now,
      expires: now + INVITE_DAYS * 86400_000,
    }
    this.invites.push(invite)
    this.save()
    return { token, expires: invite.expires }
  }

  revokeInvite(id: string) {
    const before = this.invites.length
    this.invites = this.invites.filter((i) => i.id !== id)
    if (this.invites.length === before) throw new HttpError(404, 'no such invite')
    this.save()
  }

  /**
   * Make someone an admin or not, or deactivate or reactivate them. There must
   * always be at least one active admin left, so nobody can lock everyone out.
   */
  update(actor: User, target: User, change: { admin?: unknown; active?: unknown }) {
    const next = { admin: typeof change.admin === 'boolean' ? change.admin : target.admin, active: typeof change.active === 'boolean' ? change.active : target.active }
    if (target === actor && !next.active) throw new HttpError(400, 'You can’t deactivate your own account.')
    const admins = this.users.filter((u) => (u === target ? next.admin && next.active : u.admin && u.active))
    if (!admins.length) throw new HttpError(400, 'There has to be at least one active admin.')
    target.admin = next.admin
    target.active = next.active
    this.save()
    return target
  }
}
