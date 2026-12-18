// Each user's vault, as the server sees it: opaque encrypted items with version
// numbers, and encrypted attachment blobs. The server can't read any of it:
// not the text, not the file names, not the folder structure. It only keeps
// versions in order, refuses writes based on a stale version, keeps history,
// and tells a user's other devices when something changed.
//
//   <data>/users/<uid>/items/<id>/<v>.bin   one version of an item
//   <data>/users/<uid>/items/<id>/<v>.del   the item was deleted at version v
//   <data>/users/<uid>/blobs/<id>           an attachment's bytes
//
// Version numbers count up per user, so the highest one in an item's folder is
// its current state, and the highest overall is the vault's version.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { HttpError } from './http.ts'

const SNAPSHOT_INTERVAL = 5 * 60_000 // keep at most one old version per 5 minutes of editing
const MAX_HISTORY = 200
const MAX_ITEM = 16 * 1024 * 1024
export const MAX_BLOB = 100 * 1024 * 1024
const MIN_SEALED = 28 // a 12-byte nonce and a 16-byte tag around nothing
const ID = /^[A-Za-z0-9_-]{16,64}$/
const B64 = /^[A-Za-z0-9_-]+$/

type Rec = { v: number; time: number; size: number; deleted: boolean; data?: Buffer }
type Version = { v: number; del: boolean; size: number; time: number }

export type Op =
  | { op: 'put'; id: string; base?: number | null; data: string; snapshot?: boolean }
  | { op: 'delete'; id: string; base?: number }
  | { op: 'move'; from: string; to: string; base?: number; data: string; snapshot?: boolean }
export type ItemEvent = { id: string; v: number; data?: string; deleted?: true }
export type StoreEvent =
  | { type: 'items'; v: number; items: ItemEvent[]; moves: [string, string][]; origin?: string }
  | { type: 'account'; user: unknown }

export function checkId(id: unknown): string {
  if (typeof id !== 'string' || !ID.test(id)) throw new HttpError(400, 'invalid id')
  return id
}

function parseOps(raw: unknown): Op[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 5000) throw new HttpError(400, 'ops must be a non-empty list')
  const seen = new Set<string>()
  const id = (v: unknown) => {
    const s = checkId(v)
    if (seen.has(s)) throw new HttpError(400, 'an item appears twice in one batch')
    seen.add(s)
    return s
  }
  const data = (v: unknown) => {
    if (typeof v !== 'string' || !B64.test(v) || v.length > (MAX_ITEM * 4) / 3 + 4 || Buffer.byteLength(v, 'base64url') < MIN_SEALED)
      throw new HttpError(400, 'invalid data')
    return v
  }
  const base = (v: unknown, allowNull: boolean) => {
    if (v === undefined) return undefined
    if (v === null && allowNull) return null
    if (Number.isSafeInteger(v) && (v as number) > 0) return v as number
    throw new HttpError(400, 'invalid base version')
  }
  const snapshot = (v: unknown) => (typeof v === 'boolean' ? v : undefined)
  return raw.map((o: Record<string, unknown>): Op => {
    switch (o?.op) {
      case 'put':
        return { op: 'put', id: id(o.id), base: base(o.base, true), data: data(o.data), snapshot: snapshot(o.snapshot) }
      case 'delete':
        return { op: 'delete', id: id(o.id), base: base(o.base, false) as number | undefined }
      case 'move':
        return { op: 'move', from: id(o.from), to: id(o.to), base: base(o.base, false) as number | undefined, data: data(o.data), snapshot: snapshot(o.snapshot) }
      default:
        throw new HttpError(400, 'unknown op')
    }
  })
}

async function atomicWrite(file: string, data: Buffer) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(4).toString('hex')}.tmp`)
  await fsp.writeFile(tmp, data)
  await fsp.rename(tmp, file)
}

export class UserStore {
  private itemsDir: string
  private blobsDir: string
  private items = new Map<string, Rec>()
  private listeners = new Set<(e: StoreEvent) => void>()
  private queue: Promise<unknown> = Promise.resolve()
  version = 0
  /** Bytes on disk, history and attachments included. */
  bytes = 0

  constructor(dir: string) {
    this.itemsDir = path.join(dir, 'items')
    this.blobsDir = path.join(dir, 'blobs')
  }

  async load() {
    await fsp.mkdir(this.itemsDir, { recursive: true })
    await fsp.mkdir(this.blobsDir, { recursive: true })
    for (const id of await fsp.readdir(this.itemsDir)) {
      if (!ID.test(id)) continue
      const versions = await this.versions(id)
      if (!versions.length) continue
      const cur = versions[0]
      const rec: Rec = { v: cur.v, time: cur.time, size: cur.size, deleted: cur.del }
      if (!cur.del) rec.data = await fsp.readFile(this.file(id, cur.v))
      this.items.set(id, rec)
      for (const x of versions) {
        this.version = Math.max(this.version, x.v)
        this.bytes += x.size
      }
    }
    for (const name of await fsp.readdir(this.blobsDir)) {
      if (ID.test(name)) this.bytes += (await fsp.stat(path.join(this.blobsDir, name))).size
    }
    return this
  }

  private file(id: string, v: number, del = false) {
    return path.join(this.itemsDir, id, `${v}.${del ? 'del' : 'bin'}`)
  }

  /** An item's versions on disk, newest first. */
  private async versions(id: string): Promise<Version[]> {
    const dir = path.join(this.itemsDir, id)
    const out: Version[] = []
    for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
      const m = /^(\d+)\.(bin|del)$/.exec(name)
      if (!m) continue
      const st = await fsp.stat(path.join(dir, name))
      out.push({ v: Number(m[1]), del: m[2] === 'del', size: st.size, time: Math.floor(st.mtimeMs) })
    }
    return out.sort((a, b) => b.v - a.v)
  }

  private live(id: string) {
    const r = this.items.get(id)
    return r && !r.deleted ? r : undefined
  }

  // ── reading ────────────────────────────────────────────────────────────────

  list() {
    const items: { id: string; v: number; data: string }[] = []
    for (const [id, r] of this.items) if (!r.deleted) items.push({ id, v: r.v, data: r.data!.toString('base64url') })
    return { v: this.version, items }
  }

  /** Earlier versions of an item (not the current one), newest first. */
  async history(id: string) {
    const cur = this.items.get(checkId(id))
    return (await this.versions(id)).filter((x) => !x.del && x.v !== cur?.v).map(({ v, time, size }) => ({ v, time, size }))
  }

  async readVersion(id: string, v: number) {
    try {
      return await fsp.readFile(this.file(checkId(id), v))
    } catch {
      throw new HttpError(404, 'version not found')
    }
  }

  /** Deleted items, each with the last version it had before it was deleted. */
  async trash() {
    const out: { id: string; v: number; time: number; data: string }[] = []
    for (const [id, r] of this.items) {
      if (!r.deleted) continue
      const last = (await this.versions(id)).find((x) => !x.del)
      if (last) out.push({ id, v: r.v, time: r.time, data: (await fsp.readFile(this.file(id, last.v))).toString('base64url') })
    }
    return out.sort((a, b) => b.time - a.time)
  }

  // ── writing (one batch at a time) ──────────────────────────────────────────

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  /**
   * Apply a list of changes all together, or none of them if any is based on a
   * version that's no longer current. `base` null means "must not exist";
   * a number means "must be exactly this version"; left out, no check.
   */
  batch(rawOps: unknown, origin?: string) {
    const ops = parseOps(rawOps)
    return this.exclusive(async () => {
      const conflicts = new Set<string>()
      for (const op of ops) {
        if (op.op === 'put') {
          const cur = this.live(op.id)
          if (op.base === null ? cur : typeof op.base === 'number' && cur?.v !== op.base) conflicts.add(op.id)
        } else {
          const id = op.op === 'move' ? op.from : op.id
          const cur = this.live(id)
          if (!cur || (op.base !== undefined && cur.v !== op.base)) conflicts.add(id)
          if (op.op === 'move' && this.live(op.to)) conflicts.add(op.to)
        }
      }
      if (conflicts.size) {
        const current = [...conflicts].map((id) => {
          const c = this.live(id)
          return { id, current: c ? { id, v: c.v, data: c.data!.toString('base64url') } : null }
        })
        throw new HttpError(409, 'changed on the server', { conflicts: current })
      }

      const events: ItemEvent[] = []
      const moves: [string, string][] = []
      const results: { id: string; v: number }[] = []
      for (const op of ops) {
        if (op.op === 'put') {
          const v = await this.write(op.id, op.data, op.snapshot)
          results.push({ id: op.id, v })
          events.push({ id: op.id, v, data: op.data })
        } else if (op.op === 'delete') {
          const v = ++this.version
          await fsp.writeFile(this.file(op.id, v, true), '')
          this.items.set(op.id, { v, time: Date.now(), size: 0, deleted: true })
          results.push({ id: op.id, v })
          events.push({ id: op.id, v, deleted: true })
        } else {
          await this.moveHistory(op.from, op.to)
          this.items.set(op.to, this.items.get(op.from)!)
          this.items.delete(op.from)
          const v = await this.write(op.to, op.data, op.snapshot)
          results.push({ id: op.to, v })
          events.push({ id: op.from, v, deleted: true }, { id: op.to, v, data: op.data })
          moves.push([op.from, op.to])
        }
      }
      this.broadcast({ type: 'items', v: this.version, items: events, moves, origin })
      return { v: this.version, items: results }
    })
  }

  private async write(id: string, data: string, snapshot?: boolean) {
    const buf = Buffer.from(data, 'base64url')
    await fsp.mkdir(path.join(this.itemsDir, id), { recursive: true })
    const prev = this.live(id)
    const v = ++this.version
    await atomicWrite(this.file(id, v), buf)
    this.bytes += buf.length
    this.items.set(id, { v, time: Date.now(), size: buf.length, deleted: false, data: buf })
    if (prev) await this.prune(id, prev, snapshot)
    return v
  }

  /**
   * Decide whether the version just replaced stays as history: always if the
   * client asks (a restore), never if it says not to (it was empty), and
   * otherwise if it's the first or 5+ minutes newer than the last one kept.
   */
  private async prune(id: string, prev: Rec, snapshot?: boolean) {
    const older = (await this.versions(id)).filter((x) => !x.del && x.v < prev.v)
    const keep = snapshot ?? (!older.length || prev.time - older[0].time >= SNAPSHOT_INTERVAL)
    if (!keep) {
      await fsp.rm(this.file(id, prev.v), { force: true })
      this.bytes -= prev.size
    }
    for (const x of older.slice(MAX_HISTORY - (keep ? 1 : 0))) {
      await fsp.rm(this.file(id, x.v), { force: true })
      this.bytes -= x.size
    }
  }

  /** A renamed item keeps its history: its versions move to the new id. */
  private async moveHistory(from: string, to: string) {
    const src = path.join(this.itemsDir, from)
    const dst = path.join(this.itemsDir, to)
    if (!fs.existsSync(dst)) return fsp.rename(src, dst)
    // `to` once existed and was deleted: its old versions stay, interleaved.
    for (const name of await fsp.readdir(src)) await fsp.rename(path.join(src, name), path.join(dst, name))
    await fsp.rm(src, { recursive: true, force: true })
  }

  // ── attachments ────────────────────────────────────────────────────────────

  /** Blobs are written once and never change; a new upload gets a new id. */
  putBlob(id: string, data: Buffer) {
    checkId(id)
    if (data.length < MIN_SEALED) throw new HttpError(400, 'invalid data')
    return this.exclusive(async () => {
      const file = path.join(this.blobsDir, id)
      if (fs.existsSync(file)) throw new HttpError(409, 'blob exists')
      await atomicWrite(file, data)
      this.bytes += data.length
    })
  }

  blobPath(id: string) {
    return path.join(this.blobsDir, checkId(id))
  }

  // ── live updates ───────────────────────────────────────────────────────────

  subscribe(fn: (e: StoreEvent) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  broadcast(e: StoreEvent) {
    for (const fn of this.listeners) fn(e)
  }
}

/** Every user's store, opened on first use. */
export class Stores {
  private open = new Map<string, Promise<UserStore>>()
  private dataDir: string
  constructor(dataDir: string) {
    this.dataDir = dataDir
  }

  get(uid: string): Promise<UserStore> {
    let s = this.open.get(uid)
    if (!s) {
      s = new UserStore(path.join(this.dataDir, 'users', uid)).load()
      this.open.set(uid, s)
      s.catch(() => this.open.delete(uid))
    }
    return s
  }
}
