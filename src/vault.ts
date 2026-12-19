// The encrypted vault. The app thinks in paths ("Daily/2026-12-18.md"); the
// server only knows opaque items. Each note, attachment, folder and the
// settings is one item, encrypted here before it's sent. An item's id is an
// HMAC of its path, so the server can still keep one item per path and catch
// conflicting edits, without learning any names. Renaming re-encrypts an item
// under its new path's id; the server carries its history along.
//
// This module keeps the decrypted items in memory and offers the operations
// the rest of the app needs, in terms of paths.
import { API, ApiError, request } from './api'
import { itemId, newId, openBlob, openItem, sealBlob, sealItem, type VaultKeys } from './crypto'
import type { FileEntry, Settings } from './store'
import { dirname, extOf, isImage, isNote, within } from './util'

export type Item =
  | { kind: 'note'; path: string; content: string; mtime: number }
  | { kind: 'file'; path: string; size: number; mtime: number; type: string; blob: string }
  | { kind: 'folder'; path: string }
  | { kind: 'settings'; settings: Partial<Settings> }
type PathItem = Exclude<Item, { kind: 'settings' }>

type Op =
  | { op: 'put'; id: string; base?: number | null; data: string; snapshot?: boolean }
  | { op: 'delete'; id: string; base?: number }
  | { op: 'move'; from: string; to: string; base?: number; data: string; snapshot?: boolean }
type Wire = { id: string; v: number; data: string }
type BatchResult = { v: number; items: { id: string; v: number }[] }

let keys: VaultKeys | null = null
/** id → its current version and decrypted contents */
const items = new Map<string, { v: number; item: Item }>()
/** path → id */
const byPath = new Map<string, string>()
/** name → id (HMACs are async, so cache them) */
const idCache = new Map<string, string>()

export function setKeys(k: VaultKeys | null) {
  keys = k
  items.clear()
  byPath.clear()
  idCache.clear()
}

function k() {
  if (!keys) throw new Error('The vault is locked.')
  return keys
}

async function idOf(name: string) {
  let id = idCache.get(name)
  if (!id) idCache.set(name, (id = await itemId(k(), name)))
  return id
}
const pathId = (path: string) => idOf('path:' + path)
const SETTINGS = 'settings'

const pathOf = (item: Item) => (item.kind === 'settings' ? null : item.path)

function remember(id: string, v: number, item: Item) {
  forget(id)
  items.set(id, { v, item })
  const p = pathOf(item)
  if (p !== null) byPath.set(p, id)
}

function forget(id: string) {
  const old = items.get(id)
  if (!old) return
  items.delete(id)
  const p = pathOf(old.item)
  if (p !== null && byPath.get(p) === id) byPath.delete(p)
}

const validPath = (p: unknown) =>
  typeof p === 'string' && p.length > 0 && p.length < 1024 && !p.includes('\0') && p.split('/').every((s) => s && !s.startsWith('.'))

/** Decrypt an item, and check it's filed under the id its path gives (so the server can't shuffle items around). */
async function decode(w: Wire, checkId = true): Promise<Item | null> {
  try {
    const item = await openItem<Item>(k(), w.data)
    if (item.kind !== 'settings' && !validPath(item.path)) throw new Error('invalid path')
    if (checkId && w.id !== (item.kind === 'settings' ? await idOf(SETTINGS) : await pathId(item.path))) throw new Error('filed under the wrong id')
    return item
  } catch (e) {
    console.warn('tungsten: skipped an item that didn’t decrypt or verify:', w.id, e)
    return null
  }
}

function entry(v: number, item: Extract<Item, { kind: 'note' | 'file' }>): FileEntry {
  return item.kind === 'note'
    ? { path: item.path, size: item.content.length, mtime: item.mtime, hash: String(v), content: item.content }
    : { path: item.path, size: item.size, mtime: item.mtime, hash: String(v) }
}

const seal = (item: Item) => sealItem(k(), item)

function batch(ops: Op[]) {
  return request<BatchResult>('POST', '/api/batch', { ops })
}

// ── reading ──────────────────────────────────────────────────────────────────

export type Snapshot = { files: FileEntry[]; folders: string[]; settings: Partial<Settings> }

/** Fetch and decrypt the whole vault. */
export async function snapshot(): Promise<Snapshot> {
  const res = await request<{ v: number; items: Wire[] }>('GET', '/api/items')
  const decoded = await Promise.all(res.items.map(async (w) => [w, await decode(w)] as const))
  items.clear()
  byPath.clear()
  for (const [w, item] of decoded) if (item) remember(w.id, w.v, item)
  const out: Snapshot = { files: [], folders: [], settings: {} }
  for (const { v, item } of items.values()) {
    if (item.kind === 'folder') out.folders.push(item.path)
    else if (item.kind === 'settings') out.settings = item.settings
    else out.files.push(entry(v, item))
  }
  return out
}

export const exists = (path: string) => byPath.has(path)

// ── writing ──────────────────────────────────────────────────────────────────

/** A 409 from the server, with the current item decrypted (as the old plain-text API returned it). */
async function conflict(e: unknown): Promise<never> {
  if (!(e instanceof ApiError && e.status === 409)) throw e
  const cur: Wire | null = e.body?.conflicts?.[0]?.current ?? null
  const item = cur ? await decode(cur) : null
  if (cur && item) remember(cur.id, cur.v, item)
  throw new ApiError(409, 'This changed on another device.', { current: item && (item.kind === 'note' || item.kind === 'file') ? entry(cur!.v, item) : null })
}

/**
 * Save a note. `base` is the version it was edited from: a version means
 * "replace exactly that", null means "create, must not exist", undefined skips
 * the check. A mismatch throws a 409 carrying the current note.
 */
export async function saveNote(path: string, content: string, base: string | null | undefined, snapshot = false) {
  const id = await pathId(path)
  const item: Item = { kind: 'note', path, content, mtime: Date.now() }
  const op: Op = { op: 'put', id, base: base == null ? base : Number(base), data: await seal(item) }
  const prev = items.get(id)?.item
  if (snapshot) op.snapshot = true
  // An empty note isn't worth a history entry.
  else if (prev?.kind === 'note' && !prev.content.trim()) op.snapshot = false
  const r = await batch([op]).catch(conflict)
  remember(id, r.items[0].v, item)
  return entry(r.items[0].v, item)
}

/** Upload an attachment, as "name 1.ext", "name 2.ext"... if the name is taken. */
export async function upload(path: string, file: Blob): Promise<FileEntry> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const blob = newId()
  await request('PUT', `/api/blobs/${blob}`, await sealBlob(k(), blob, bytes))
  const ext = extOf(path)
  const base = path.slice(0, path.length - ext.length)
  for (let i = 0; ; i++) {
    const target = i ? `${base} ${i}${ext}` : path
    if (byPath.has(target)) continue
    const id = await pathId(target)
    const item: Item = { kind: 'file', path: target, size: bytes.length, mtime: Date.now(), type: file.type, blob }
    try {
      const r = await batch([{ op: 'put', id, base: null, data: await seal(item) }])
      remember(id, r.items[0].v, item)
      return entry(r.items[0].v, item)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409) || i > 100) throw e
    }
  }
}

/** Moving or deleting the last thing out of a folder shouldn't make the folder vanish. */
async function keepFolder(folder: string, ops: Op[], leaving: (p: string) => boolean) {
  if (!folder) return
  for (const p of byPath.keys()) if (within(p, folder) && !leaving(p)) return
  ops.push({ op: 'put', id: await pathId(folder), base: null, data: await seal({ kind: 'folder', path: folder }) })
}

/** Run a batch and keep the item map in step. Returns the notes and files it wrote, at their new versions. */
async function apply(ops: Op[], after: Map<string, Item>) {
  const r = await batch(ops).catch((e) => {
    if (e instanceof ApiError && e.status === 409) throw new ApiError(409, 'Something here changed on another device. Try again.')
    throw e
  })
  const written: FileEntry[] = []
  ops.forEach((op, i) => {
    if (op.op === 'move') forget(op.from)
    if (op.op === 'delete') forget(op.id)
    const id = op.op === 'move' ? op.to : op.op === 'put' ? op.id : null
    if (!id) return
    const item = after.get(id)!
    remember(id, r.items[i].v, item)
    if (item.kind === 'note' || item.kind === 'file') written.push(entry(r.items[i].v, item))
  })
  return written
}

/**
 * Rename or move a file or folder (and everything in it). Each moved item gets
 * a new version, so this returns them for open editors to save on top of.
 */
export async function rename(from: string, to: string): Promise<FileEntry[]> {
  if (from === to) return []
  if (within(to, from)) throw new ApiError(400, 'A folder can’t be moved into itself.')
  const moving = [...byPath].filter(([p]) => within(p, from))
  if (!moving.length) throw new ApiError(404, 'That no longer exists.')
  const ops: Op[] = []
  const after = new Map<string, Item>()
  for (const [p, id] of moving) {
    const cur = items.get(id)!
    const item = { ...(cur.item as PathItem), path: to + p.slice(from.length) }
    const nid = await pathId(item.path)
    ops.push({ op: 'move', from: id, to: nid, base: cur.v, data: await seal(item) })
    after.set(nid, item)
  }
  const n = ops.length
  await keepFolder(dirname(from), ops, (p) => within(p, from))
  for (const op of ops.slice(n)) after.set((op as { id: string }).id, { kind: 'folder', path: dirname(from) })
  return apply(ops, after)
}

/** Delete a file or folder (and everything in it). Deleted items stay recoverable from the trash. */
export async function remove(path: string) {
  const doomed = [...byPath].filter(([p]) => within(p, path))
  if (!doomed.length) throw new ApiError(404, 'That no longer exists.')
  const ops: Op[] = doomed.map(([, id]) => ({ op: 'delete', id }))
  const after = new Map<string, Item>()
  await keepFolder(dirname(path), ops, (p) => within(p, path))
  for (const op of ops.slice(doomed.length)) after.set((op as { id: string }).id, { kind: 'folder', path: dirname(path) })
  await apply(ops, after)
}

export async function mkdir(path: string) {
  const id = await pathId(path)
  if (items.get(id)?.item.kind === 'folder') return
  if (byPath.has(path)) throw new ApiError(409, 'A file with that name already exists.')
  const item: Item = { kind: 'folder', path }
  try {
    const r = await batch([{ op: 'put', id, base: null, data: await seal(item) }])
    remember(id, r.items[0].v, item)
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) throw new ApiError(409, 'Something with that name already exists.')
    throw e
  }
}

export async function saveSettings(settings: Settings) {
  const id = await idOf(SETTINGS)
  const item: Item = { kind: 'settings', settings }
  const r = await batch([{ op: 'put', id, data: await seal(item) }])
  remember(id, r.items[0].v, item)
  return settings
}

/** Create notes that don't exist yet (a new account's welcome notes). */
export async function seed(notes: Record<string, string>) {
  const ops: Op[] = []
  const after = new Map<string, Item>()
  for (const [path, content] of Object.entries(notes)) {
    const id = await pathId(path)
    const item: Item = { kind: 'note', path, content, mtime: Date.now() }
    ops.push({ op: 'put', id, base: null, data: await seal(item) })
    after.set(id, item)
  }
  await apply(ops, after)
}

// ── history and trash ────────────────────────────────────────────────────────

export async function history(path: string) {
  const list = await request<{ v: number; time: number; size: number }[]>('GET', `/api/items/${await pathId(path)}/history`)
  return list.map((h) => ({ id: String(h.v), time: h.time, size: h.size }))
}

export async function historyVersion(path: string, version: string) {
  const { data } = await request<{ data: string }>('GET', `/api/items/${await pathId(path)}/versions/${version}`)
  // Versions from before a rename were filed under the old path's id.
  const item = await decode({ id: '', v: 0, data }, false)
  return { content: item?.kind === 'note' ? item.content : '' }
}

export type TrashEntry = { id: string; time: number; item: Extract<Item, { kind: 'note' | 'file' }> }

export async function trash(): Promise<TrashEntry[]> {
  const list = await request<(Wire & { time: number })[]>('GET', '/api/trash')
  const out: TrashEntry[] = []
  for (const w of list) {
    const item = await decode(w)
    if (item?.kind === 'note' || item?.kind === 'file') out.push({ id: w.id, time: w.time, item })
  }
  return out
}

/** Bring a deleted item back, under "(restored)" if something now has its name. */
export async function restore(t: TrashEntry): Promise<FileEntry> {
  const ext = isNote(t.item.path) ? '.md' : extOf(t.item.path)
  const base = t.item.path.slice(0, t.item.path.length - ext.length)
  for (let i = 0; ; i++) {
    const path = i === 0 ? t.item.path : `${base} (restored${i > 1 ? ' ' + i : ''})${ext}`
    if (byPath.has(path)) continue
    const id = await pathId(path)
    const item = { ...t.item, path }
    try {
      const r = await batch([{ op: 'put', id, base: null, data: await seal(item) }])
      remember(id, r.items[0].v, item)
      return entry(r.items[0].v, item)
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409) || i > 100) throw e
    }
  }
}

// ── live changes from other devices ──────────────────────────────────────────

export type ServerItems = { items: { id: string; v: number; data?: string; deleted?: true }[]; moves: [string, string][] }
export type Change =
  | { type: 'change'; file: FileEntry }
  | { type: 'delete'; path: string; folder: boolean }
  | { type: 'rename'; from: string; to: string }
  | { type: 'folder'; path: string }
  | { type: 'settings'; settings: Partial<Settings> }

/** What a server event means in the app's terms, renames first. Keeps the item map current. */
export async function changesFrom(e: ServerItems): Promise<Change[]> {
  const decoded = new Map<string, Item>()
  for (const it of e.items) {
    if (!it.data) continue
    const item = await decode(it as Wire)
    if (item) decoded.set(it.id, item)
  }
  const out: Change[] = []
  const moved = new Set<string>()
  for (const [from, to] of e.moves) {
    const before = items.get(from)?.item
    const now = decoded.get(to)
    if (before && now && before.kind !== 'settings' && now.kind !== 'settings') {
      out.push({ type: 'rename', from: before.path, to: now.path })
      moved.add(from)
    }
  }
  for (const it of e.items) {
    if (it.deleted) {
      const before = items.get(it.id)?.item
      if (before && before.kind !== 'settings' && !moved.has(it.id)) out.push({ type: 'delete', path: before.path, folder: before.kind === 'folder' })
      forget(it.id)
      continue
    }
    const item = decoded.get(it.id)
    if (!item) continue
    remember(it.id, it.v, item)
    if (item.kind === 'settings') out.push({ type: 'settings', settings: item.settings })
    else if (item.kind === 'folder') out.push({ type: 'folder', path: item.path })
    else out.push({ type: 'change', file: entry(it.v, item) })
  }
  return out
}

// ── attachments ──────────────────────────────────────────────────────────────

// Decrypted files become blob: URLs, which belong to this app's origin. Only
// media gets its real type; anything else is served as a download, so an
// uploaded HTML file can never be opened as a page that runs script with this
// app's keys in reach. SVG is the exception: it's an image that can carry
// script, and opened on its own (in a new tab, say) a blob: SVG runs it in this
// origin, without the app's Content-Security-Policy. So SVGs get a data: URL,
// which opens with an opaque origin that can't reach anything of the app's.
const SAFE_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.pdf': 'application/pdf',
}
const urls = new Map<string, Promise<string>>()

function fileItem(path: string) {
  const id = byPath.get(path)
  const it = id ? items.get(id)?.item : undefined
  return it?.kind === 'file' ? it : null
}

/** A file's decrypted bytes. */
export async function readFile(path: string): Promise<Uint8Array<ArrayBuffer>> {
  const it = fileItem(path)
  if (!it) throw new ApiError(404, 'That file no longer exists.')
  return openBlob(k(), it.blob, await request<Uint8Array<ArrayBuffer>>('GET', `/api/blobs/${it.blob}`, undefined, { raw: true }))
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })

/** A URL for a file (blob:, or data: for an SVG), decrypted on first use. Null if there's no such file. */
export function fileUrl(path: string): Promise<string> | null {
  const it = fileItem(path)
  if (!it) return null
  let url = urls.get(it.blob)
  if (!url) {
    url = readFile(path).then((bytes) => {
      const blob = new Blob([bytes], { type: SAFE_TYPES[extOf(path)] ?? 'application/octet-stream' })
      return blob.type === 'image/svg+xml' ? dataUrl(blob) : URL.createObjectURL(blob)
    })
    urls.set(it.blob, url)
    url.catch(() => urls.delete(it.blob))
  }
  return url
}

/** Where every image's encrypted bytes live, so the service worker can keep them for offline use. */
export function imageBlobUrls() {
  const out: string[] = []
  for (const { item } of items.values()) if (item.kind === 'file' && isImage(item.path)) out.push(`${API || location.origin}/api/blobs/${item.blob}`)
  return out
}

/** Every file and folder, for export. */
export function allItems(): PathItem[] {
  return [...items.values()].map((x) => x.item).filter((i): i is PathItem => i.kind !== 'settings')
}

// ── import ───────────────────────────────────────────────────────────────────

/**
 * Add files from a folder on this device (an Obsidian vault, or Tungsten's old
 * plain-text data/vault). Paths that already exist are skipped, never overwritten.
 */
export async function importFiles(list: { path: string; file: File }[], progress: (done: number) => void) {
  let done = 0
  let imported = 0
  let skipped = 0
  let pending: Op[] = []
  let pendingBytes = 0
  const after = new Map<string, Item>()
  const flush = async () => {
    if (!pending.length) return
    const ops = pending
    pending = []
    pendingBytes = 0
    try {
      await apply(ops, after)
      imported += ops.length
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e
      // Something appeared meanwhile: go one by one and skip what's taken.
      for (const op of ops) {
        try {
          await apply([op], after)
          imported++
        } catch (e2) {
          if (!(e2 instanceof ApiError && e2.status === 409)) throw e2
          skipped++
        }
      }
    }
  }
  for (const { path, file } of list) {
    if (!validPath(path) || byPath.has(path)) skipped++
    else {
      const id = await pathId(path)
      let item: Item
      if (isNote(path)) item = { kind: 'note', path, content: await file.text(), mtime: file.lastModified || Date.now() }
      else {
        const blob = newId()
        await request('PUT', `/api/blobs/${blob}`, await sealBlob(k(), blob, new Uint8Array(await file.arrayBuffer())))
        item = { kind: 'file', path, size: file.size, mtime: file.lastModified || Date.now(), type: file.type, blob }
      }
      const data = await seal(item)
      pending.push({ op: 'put', id, base: null, data })
      pendingBytes += data.length
      after.set(id, item)
      if (pending.length >= 200 || pendingBytes > 8 * 1024 * 1024) await flush()
    }
    progress(++done)
  }
  await flush()
  return { imported, skipped }
}
