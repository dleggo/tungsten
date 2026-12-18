// The vault: a folder of plain files on disk, mirrored in memory so the whole
// thing can be served in one request. Markdown files keep their text in memory;
// other files (images, PDFs...) only their metadata.
//
//   <data>/vault/          the notes, Obsidian-compatible
//   <data>/vault/.trash/   deleted files (hidden, like Obsidian's own trash)
//   <data>/history/<path>/ snapshots of each note, named by epoch millis
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { seedVault } from './seed.ts'

const SNAPSHOT_INTERVAL = 5 * 60_000 // at most one snapshot per note per 5 min of editing
const MAX_SNAPSHOTS = 200

export type FileMeta = { path: string; size: number; mtime: number; hash: string; content?: string }
export type VaultEvent =
  | { type: 'change'; file: FileMeta; origin?: string }
  | { type: 'delete'; path: string; folder: boolean; origin?: string }
  | { type: 'rename'; from: string; to: string; origin?: string }
  | { type: 'folder'; path: string; origin?: string }
  | { type: 'settings'; settings: unknown; origin?: string }

export class HttpError extends Error {
  status: number
  body?: unknown
  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.status = status
    this.body = body
  }
}

export const isMarkdown = (p: string) => /\.md$/i.test(p)
const hashOf = (buf: Buffer) => crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const within = (p: string, folder: string) => p === folder || p.startsWith(folder + '/')

/** Normalize a client-supplied vault path; rejects traversal and hidden segments. */
export function cleanPath(p: unknown): string {
  if (typeof p !== 'string') throw new HttpError(400, 'path required')
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.')
  if (!parts.length || p.includes('\0') || parts.some((s) => s === '..' || s.startsWith('.')))
    throw new HttpError(400, 'invalid path')
  return parts.join('/')
}

export class Vault {
  readonly root: string
  private historyRoot: string
  private trashRoot: string
  private files = new Map<string, FileMeta>()
  private folders = new Set<string>()
  private listeners = new Set<(e: VaultEvent) => void>()
  private pending = new Map<string, NodeJS.Timeout>()
  private queue: Promise<unknown> = Promise.resolve()
  version = 0

  constructor(dataDir: string) {
    this.root = path.join(dataDir, 'vault')
    this.historyRoot = path.join(dataDir, 'history')
    this.trashRoot = path.join(this.root, '.trash')
  }

  async init() {
    await fsp.mkdir(this.root, { recursive: true })
    await fsp.mkdir(this.historyRoot, { recursive: true })
    if ((await fsp.readdir(this.root)).length === 0) await seedVault(this.root)
    await this.scanDir('', false)
    this.watch()
    console.log(`vault: ${this.files.size} files in ${this.root}`)
  }

  // ── reading ────────────────────────────────────────────────────────────────

  snapshot() {
    return { version: this.version, files: [...this.files.values()], folders: [...this.folders] }
  }

  get(rel: string) {
    return this.files.get(rel)
  }

  abs(rel: string) {
    return path.join(this.root, rel)
  }

  subscribe(fn: (e: VaultEvent) => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  broadcast(e: VaultEvent) {
    this.version++
    for (const fn of this.listeners) fn(e)
  }

  // ── writing (all mutations run one at a time) ──────────────────────────────

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => {})
    return run
  }

  /**
   * Write a note. `baseHash` is the version the client edited: a string means
   * "replace exactly this version", null means "create, must not exist", and
   * undefined skips the check. A mismatch is a 409 carrying the current file.
   */
  writeNote(rel: string, content: string, baseHash: string | null | undefined, origin: string, forceSnapshot = false) {
    return this.exclusive(async () => {
      if (!isMarkdown(rel)) throw new HttpError(400, 'notes must end in .md')
      const existing = this.files.get(rel)
      if (baseHash !== undefined && (existing?.hash ?? null) !== baseHash)
        throw new HttpError(409, 'note changed on the server', { current: existing ?? null })
      if (existing && existing.content === content) return existing
      if (existing?.content) await this.snapshotNote(rel, existing.content, forceSnapshot)
      await this.atomicWrite(rel, Buffer.from(content, 'utf8'))
      const file = await this.load(rel)
      this.addParents(rel)
      this.broadcast({ type: 'change', file, origin })
      return file
    })
  }

  /** Store an uploaded file, renaming it "name 1.ext", "name 2.ext"... if taken. */
  upload(rel: string, data: Buffer, origin: string) {
    return this.exclusive(async () => {
      const ext = path.extname(rel)
      const stem = rel.slice(0, rel.length - ext.length)
      let target = rel
      for (let i = 1; this.files.has(target) || fs.existsSync(this.abs(target)); i++) target = `${stem} ${i}${ext}`
      await this.atomicWrite(target, data)
      const file = await this.load(target)
      this.addParents(target)
      this.broadcast({ type: 'change', file, origin })
      return file
    })
  }

  rename(from: string, to: string, origin: string) {
    return this.exclusive(async () => {
      const isFolder = this.folders.has(from)
      if (!isFolder && !this.files.has(from)) throw new HttpError(404, 'not found')
      if (from === to) return
      if (isFolder && within(to, from)) throw new HttpError(400, 'cannot move a folder into itself')
      const caseOnly = from.toLowerCase() === to.toLowerCase()
      if (!caseOnly && (this.files.has(to) || this.folders.has(to) || fs.existsSync(this.abs(to))))
        throw new HttpError(409, 'a file with that name already exists')
      await fsp.mkdir(path.dirname(this.abs(to)), { recursive: true })
      await fsp.rename(this.abs(from), this.abs(to))
      // Rekey everything at or under `from`, and carry its history along.
      for (const [p, f] of [...this.files]) {
        if (!within(p, from)) continue
        this.files.delete(p)
        const np = to + p.slice(from.length)
        this.files.set(np, { ...f, path: np })
      }
      for (const p of [...this.folders]) {
        if (!within(p, from)) continue
        this.folders.delete(p)
        this.folders.add(to + p.slice(from.length))
      }
      this.addParents(to)
      const hFrom = path.join(this.historyRoot, from)
      if (fs.existsSync(hFrom)) {
        const hTo = path.join(this.historyRoot, to)
        await fsp.mkdir(path.dirname(hTo), { recursive: true })
        await fsp.rm(hTo, { recursive: true, force: true })
        await fsp.rename(hFrom, hTo)
      }
      this.broadcast({ type: 'rename', from, to, origin })
    })
  }

  /** Move a file or folder into .trash/ rather than deleting it outright. */
  remove(rel: string, origin: string) {
    return this.exclusive(async () => {
      const isFolder = this.folders.has(rel)
      if (!isFolder && !this.files.has(rel)) throw new HttpError(404, 'not found')
      let dest = path.join(this.trashRoot, rel)
      if (fs.existsSync(dest)) {
        const ext = isFolder ? '' : path.extname(rel)
        dest = dest.slice(0, dest.length - ext.length) + ` (${new Date().toISOString().replace(/[:.]/g, '-')})` + ext
      }
      await fsp.mkdir(path.dirname(dest), { recursive: true })
      await fsp.rename(this.abs(rel), dest)
      this.forget(rel)
      this.broadcast({ type: 'delete', path: rel, folder: isFolder, origin })
    })
  }

  mkdir(rel: string, origin: string) {
    return this.exclusive(async () => {
      if (this.files.has(rel)) throw new HttpError(409, 'a file with that name already exists')
      await fsp.mkdir(this.abs(rel), { recursive: true })
      if (!this.folders.has(rel)) {
        this.addParents(rel + '/x')
        this.broadcast({ type: 'folder', path: rel, origin })
      }
    })
  }

  // ── history ────────────────────────────────────────────────────────────────

  async historyList(rel: string) {
    const dir = path.join(this.historyRoot, rel)
    const names = await fsp.readdir(dir).catch(() => [] as string[])
    const out: { id: string; time: number; size: number }[] = []
    for (const n of names) {
      const m = /^(\d+)\.md$/.exec(n)
      if (!m) continue
      const st = await fsp.stat(path.join(dir, n))
      out.push({ id: m[1], time: Number(m[1]), size: st.size })
    }
    return out.sort((a, b) => b.time - a.time)
  }

  async historyRead(rel: string, id: string) {
    if (!/^\d+$/.test(id)) throw new HttpError(400, 'invalid version')
    try {
      return await fsp.readFile(path.join(this.historyRoot, rel, id + '.md'), 'utf8')
    } catch {
      throw new HttpError(404, 'version not found')
    }
  }

  private async snapshotNote(rel: string, oldContent: string, force: boolean) {
    const list = await this.historyList(rel)
    if (!force && list[0] && Date.now() - list[0].time < SNAPSHOT_INTERVAL) return
    if (!oldContent.trim()) return
    const dir = path.join(this.historyRoot, rel)
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${Date.now()}.md`), oldContent)
    for (const old of list.slice(MAX_SNAPSHOTS - 1)) await fsp.rm(path.join(dir, old.id + '.md'), { force: true })
  }

  // ── disk ↔ memory ──────────────────────────────────────────────────────────

  private async atomicWrite(rel: string, data: Buffer) {
    const file = this.abs(rel)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    // Hidden temp name, so the watcher and the listing both ignore it.
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(4).toString('hex')}.tmp`)
    await fsp.writeFile(tmp, data)
    await fsp.rename(tmp, file)
  }

  private async load(rel: string): Promise<FileMeta> {
    const file = this.abs(rel)
    const st = await fsp.stat(file)
    const meta: FileMeta = { path: rel, size: st.size, mtime: Math.floor(st.mtimeMs), hash: '' }
    if (isMarkdown(rel)) {
      const buf = await fsp.readFile(file)
      meta.content = buf.toString('utf8')
      meta.hash = hashOf(buf)
    } else {
      meta.hash = `${st.size.toString(36)}-${meta.mtime.toString(36)}`
    }
    this.files.set(rel, meta)
    return meta
  }

  private async scanDir(rel: string, announce: boolean) {
    const entries = await fsp.readdir(this.abs(rel), { withFileTypes: true }).catch(() => [])
    for (const d of entries) {
      if (d.name.startsWith('.')) continue
      const p = rel ? `${rel}/${d.name}` : d.name
      if (d.isDirectory()) {
        this.folders.add(p)
        if (announce) this.broadcast({ type: 'folder', path: p })
        await this.scanDir(p, announce)
      } else if (d.isFile()) {
        const file = await this.load(p)
        if (announce) this.broadcast({ type: 'change', file })
      }
    }
  }

  private addParents(rel: string) {
    for (let p = parentOf(rel); p; p = parentOf(p)) this.folders.add(p)
  }

  private forget(rel: string) {
    for (const p of [...this.files.keys()]) if (within(p, rel)) this.files.delete(p)
    for (const p of [...this.folders]) if (within(p, rel)) this.folders.delete(p)
  }

  /** Pick up edits made outside the app (Syncthing, git, real Obsidian...). */
  private watch() {
    try {
      fs.watch(this.root, { recursive: true }, (_event, name) => {
        if (!name) return
        const rel = name.toString().split(path.sep).join('/')
        if (rel.split('/').some((s) => s.startsWith('.'))) return
        clearTimeout(this.pending.get(rel))
        this.pending.set(
          rel,
          setTimeout(() => {
            this.pending.delete(rel)
            this.exclusive(() => this.syncPath(rel)).catch((e) => console.warn('watch:', e.message))
          }, 200),
        )
      })
    } catch (e) {
      console.warn('vault: file watching unavailable, external edits need a restart:', (e as Error).message)
    }
  }

  private async syncPath(rel: string) {
    const st = await fsp.stat(this.abs(rel)).catch(() => null)
    if (!st) {
      const isFolder = this.folders.has(rel)
      if (!isFolder && !this.files.has(rel)) return
      this.forget(rel)
      this.broadcast({ type: 'delete', path: rel, folder: isFolder })
      return
    }
    if (st.isDirectory()) {
      if (this.folders.has(rel)) return
      this.addParents(rel + '/x')
      this.broadcast({ type: 'folder', path: rel })
      await this.scanDir(rel, true)
      return
    }
    if (!st.isFile()) return
    const prev = this.files.get(rel)
    if (prev && prev.size === st.size && prev.mtime === Math.floor(st.mtimeMs)) return
    const file = await this.load(rel)
    this.addParents(rel)
    if (!prev || prev.hash !== file.hash) this.broadcast({ type: 'change', file })
  }
}
