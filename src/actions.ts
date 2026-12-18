// Things the user does to the vault: create, open, rename (rewriting links),
// delete, upload, daily notes and templates. Plus keeping in sync with the server.
import type { EditorView } from '@codemirror/view'
import { apiHooks, authHeader, clientId, streamEvents, ApiError } from './api'
import { linkIndex, linkText, resolve, splitLink, type Link } from './links'
import { layout, forgetPath, openPath, retarget, pruneMissing, type OpenOptions } from './layout'
import { liveViews, noteText, remoteChange, remoteDelete, remoteRename, saveAll, hasUnsaved, writeText } from './notes'
import { refreshAccount, setAccount, signOut } from './session'
import { allFolders, authed, bump, errorToast, explicitFolders, files, loaded, me, online, settings, toast, expanded, vaultRev, type Account, type FileEntry } from './store'
import { applyTemplate, basename, dirname, extOf, formatDate, isNote, join, stem, within } from './util'
import * as vault from './vault'

export function requireWritable() {
  if (me.value?.active === false) {
    toast('Your account has been deactivated, so your notes are read-only. You can still export them from Settings.', 'error', 6000)
    return false
  }
  if (online.value) return true
  toast('Offline: notes are read-only until you reconnect.', 'error')
  return false
}

export function uniquePath(path: string) {
  const taken = (p: string) => files.has(p) || allFolders.value.has(p)
  if (!taken(path)) return path
  const ext = extOf(path)
  const base = path.slice(0, path.length - ext.length)
  for (let i = 1; ; i++) if (!taken(`${base} ${i}${ext}`)) return `${base} ${i}${ext}`
}

export function expandTo(path: string) {
  const want = new Set(expanded.value)
  for (let d = dirname(path); d; d = dirname(d)) want.add(d)
  if (want.size !== expanded.value.length) expanded.value = [...want]
}

// ── creating and opening ─────────────────────────────────────────────────────

export async function createNote(opts: { folder?: string; name?: string; content?: string } & OpenOptions = {}) {
  if (!requireWritable()) return null
  const folder = opts.folder ?? settings.value.newNoteFolder
  const path = uniquePath(join(folder, (opts.name ?? 'Untitled') + '.md'))
  const content = opts.content ?? ''
  try {
    files.set(path, await vault.saveNote(path, content, null))
    bump()
    expandTo(path)
    openPath(path, { newTab: opts.newTab, split: opts.split, jump: opts.name ? undefined : { focusTitle: true } })
    return path
  } catch (e) {
    errorToast(e)
    return null
  }
}

/** Follow a link as written ("Note", "Note#Heading", "folder/Note"); creates the note if missing. */
export function openLink(link: string, from: string | null, newTab = false) {
  const { target, subpath } = splitLink(link)
  const path = target ? resolve(target, from ?? undefined) : from
  const jump = subpath.startsWith('#') ? { heading: subpath.slice(1) } : undefined
  if (path) return openPath(path, { newTab, jump })
  if (target) createNote({ folder: target.includes('/') ? dirname(target) : settings.value.newNoteFolder, name: basename(target), newTab })
}

/** Where today's daily note lives (or will, once it's created). */
export function dailyPath() {
  const s = settings.value
  return join(s.dailyFolder, formatDate(new Date(), s.dailyFormat || 'YYYY-MM-DD') + '.md')
}

export async function openDaily() {
  const s = settings.value
  const path = dailyPath()
  if (files.has(path)) return openPath(path)
  const template = s.dailyTemplate ? resolve(s.dailyTemplate) : null
  await createNote({ folder: dirname(path), name: stem(path), content: template ? applyTemplate(noteText(template), stem(path)) : '' })
}

export function templateFiles() {
  const folder = settings.value.templatesFolder
  return folder ? [...files.keys()].filter((p) => isNote(p) && within(p, folder)).sort() : []
}

export function insertTemplate(template: string, view: EditorView) {
  if (view.state.readOnly) return void requireWritable()
  view.dispatch(view.state.replaceSelection(applyTemplate(noteText(template), stem(liveViews.get(view) ?? ''))))
  view.focus()
}

export async function uploadFiles(list: File[], view: EditorView | null, folder = settings.value.attachmentsFolder) {
  if (!requireWritable()) return
  const links: string[] = []
  for (const file of list) {
    const ext = extOf(file.name) || '.' + (file.type.split('/')[1] ?? 'bin').replace('jpeg', 'jpg').replace('svg+xml', 'svg')
    // Clipboard images arrive as "image.png"; give them Obsidian-style names.
    const name = !file.name || /^image\.\w+$/i.test(file.name) ? `Pasted image ${formatDate(new Date(), 'YYYYMMDDHHmmss')}${ext}` : file.name
    try {
      const r = await vault.upload(join(folder, name), file)
      files.set(r.path, r)
      bump()
      links.push(`${file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name) ? '!' : ''}[[${linkText(r.path)}]]`)
    } catch (e) {
      errorToast(e)
    }
  }
  if (view && links.length) view.dispatch(view.state.replaceSelection(links.join('\n')))
  else if (links.length) toast(`Uploaded ${links.length} file${links.length > 1 ? 's' : ''}`)
}

// ── renaming, moving, deleting ───────────────────────────────────────────────

function renameFolders(from: string, to: string) {
  for (const d of [...explicitFolders]) {
    if (!within(d, from)) continue
    explicitFolders.delete(d)
    explicitFolders.add(to + d.slice(from.length))
  }
  expanded.value = expanded.value.map((d) => (within(d, from) ? to + d.slice(from.length) : d))
}

/** Rename or move a file or folder, then fix links that pointed into it. */
export async function renamePath(from: string, to: string) {
  if (from === to) return true
  if (!requireWritable()) return false
  if ((files.has(to) || allFolders.value.has(to)) && from.toLowerCase() !== to.toLowerCase()) {
    toast('Something with that name already exists there.', 'error')
    return false
  }
  await saveAll()
  // Collect links into what's moving before the move changes how they resolve.
  const affected: { source: string; links: Link[] }[] = []
  for (const [source, links] of linkIndex.value.outgoing) {
    // Copies: index entries are re-resolved in place once the vault changes.
    const hits = links.filter((l) => l.path && within(l.path, from)).map((l) => ({ ...l }))
    if (hits.length) affected.push({ source, links: hits })
  }
  let moved: FileEntry[]
  try {
    moved = await vault.rename(from, to)
  } catch (e) {
    errorToast(e)
    return false
  }
  remoteRename(from, to)
  for (const f of moved) remoteChange(f)
  retarget(from, to)
  renameFolders(from, to)
  bump()
  expandTo(to)

  let count = 0
  for (const { source, links } of affected) {
    const src = within(source, from) ? to + source.slice(from.length) : source
    let text = noteText(src)
    let changed = false
    for (const l of [...links].sort((a, b) => b.from - a.from)) {
      const dest = to + l.path!.slice(from.length)
      if (resolve(l.target, src) === dest) continue
      const wiki = text.startsWith(l.embed ? '![[' : '[[', l.from)
      const repl = wiki
        ? `${l.embed ? '!' : ''}[[${linkText(dest)}${l.subpath}${l.alias ? '|' + l.alias : ''}]]`
        : `${l.embed ? '!' : ''}[${l.alias}](${encodeURI(dest)}${l.subpath})`
      text = text.slice(0, l.from) + repl + text.slice(l.to)
      changed = true
      count++
    }
    if (changed) writeText(src, text)
  }
  if (count) toast(`Updated ${count} link${count === 1 ? '' : 's'} to "${basename(to)}"`)
  return true
}

export async function deletePath(path: string) {
  if (!requireWritable()) return
  try {
    await vault.remove(path)
  } catch (e) {
    return errorToast(e)
  }
  remoteDelete(path)
  forgetPath(path)
  for (const d of [...explicitFolders]) if (within(d, path)) explicitFolders.delete(d)
  bump()
  toast(`Deleted "${basename(path)}". Restore it from Settings → Recently deleted.`)
}

export async function createFolder(path: string) {
  if (!requireWritable()) return
  try {
    await vault.mkdir(path)
    explicitFolders.add(path)
    expandTo(path + '/x')
    bump()
  } catch (e) {
    errorToast(e)
  }
}

export async function logout() {
  await saveAll()
  await signOut()
}

// ── staying in sync ──────────────────────────────────────────────────────────

/** Fetch and decrypt the whole vault and merge it in. Resolves true once there's something to show. */
export async function loadVault(): Promise<boolean> {
  let data: vault.Snapshot
  try {
    data = await vault.snapshot()
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) authed.value = false
    else if (!loaded.value) throw e
    return loaded.value
  }
  const seen = new Set<string>()
  for (const f of data.files) {
    seen.add(f.path)
    if (files.get(f.path)?.hash !== f.hash) remoteChange(f)
  }
  for (const p of [...files.keys()]) if (!seen.has(p)) remoteDelete(p)
  explicitFolders.clear()
  for (const d of data.folders) explicitFolders.add(d)
  settings.value = { ...settings.value, ...data.settings }
  authed.value = true
  bump()
  pruneMissing((p) => files.has(p))
  loaded.value = true
  // Keep every image's encrypted bytes on this device, for reading offline.
  if (online.value) navigator.serviceWorker?.controller?.postMessage({ type: 'warm', urls: vault.imageBlobUrls(), headers: authHeader() })
  return true
}

type ServerEvent = ({ type: 'items'; origin?: string } & vault.ServerItems) | { type: 'account'; user: Account }

// Events are decrypted asynchronously; handle them strictly in order.
let eventQueue = Promise.resolve()
function onServerEvent(e: ServerEvent) {
  eventQueue = eventQueue
    .then(async () => {
      if (e.type === 'account') return setAccount(e.user)
      if (e.type !== 'items' || e.origin === clientId) return
      for (const change of await vault.changesFrom(e)) applyChange(change)
      bump()
    })
    .catch((err) => console.warn('tungsten: couldn’t apply a change from the server:', err))
}

function applyChange(e: vault.Change) {
  switch (e.type) {
    case 'change':
      remoteChange(e.file)
      break
    case 'delete':
      remoteDelete(e.path)
      if (!hasUnsaved()) forgetPath(e.path)
      for (const d of [...explicitFolders]) if (within(d, e.path)) explicitFolders.delete(d)
      break
    case 'rename':
      remoteRename(e.from, e.to)
      retarget(e.from, e.to)
      renameFolders(e.from, e.to)
      break
    case 'folder':
      explicitFolders.add(e.path)
      break
    case 'settings':
      settings.value = { ...settings.value, ...e.settings }
      return
  }
}

/** Live updates over server-sent events; a reconnect reloads the vault to catch anything missed. */
let stream: AbortController | null = null
let streaming = false
let missed = false
let retry: ReturnType<typeof setTimeout> | undefined

async function openStream() {
  stream?.abort()
  clearTimeout(retry)
  const ctrl = (stream = new AbortController())
  let status = 0
  try {
    status = await streamEvents(
      () => {
        streaming = true
        online.value = true
        if (missed) loadVault()
        missed = false
        refreshAccount()
      },
      onServerEvent,
      ctrl.signal,
    )
  } catch {
    if (ctrl.signal.aborted) return
  }
  if (ctrl !== stream) return
  streaming = false
  missed = true
  if (status === 401) return apiHooks.unauthorized()
  online.value = false
  retry = setTimeout(openStream, 3000)
}

export function connectEvents() {
  if (!streaming) openStream()
}

// Coming back to a backgrounded phone app: make sure we're current.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveAll()
  else if (stream && !streaming && authed.value) openStream()
})

export const openPathsNow = () => new Set(layout.value.panes.flatMap((p) => p.tabs.map((t) => t.path).filter(Boolean) as string[]))
export { vaultRev }
