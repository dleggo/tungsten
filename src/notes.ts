// Open notes and saving. Each open note has one session holding its current
// text and the server version it was based on; every editor showing that note
// stays in step with the session. Saves are debounced and carry the base
// version, so a concurrent edit elsewhere is caught (409) instead of lost.
import { signal } from '@preact/signals'
import { Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { ApiError } from './api'
import * as vault from './vault'
import { remoteEdit } from './editor/setup'
import { bump, errorToast, files, online, toast, type FileEntry } from './store'
import { dirname, formatDate, join, minimalChange, stem, within } from './util'

type Session = { path: string; text: string; base: string | null; dirty: boolean; failed?: boolean; timer?: ReturnType<typeof setTimeout>; inflight?: Promise<void> }

const sessions = new Map<string, Session>()
/** Every mounted editor and the note it shows. */
export const liveViews = new Map<EditorView, string>()
export const saveStatus = signal<'saved' | 'saving' | 'unsaved'>('saved')

/** Saving covers an edit waiting out the pause before its save as well as one on its way;
 *  unsaved means a save failed, so the latest edits are only on this device. */
function refreshStatus() {
  let st: 'saved' | 'saving' | 'unsaved' = 'saved'
  for (const s of sessions.values()) {
    if (s.dirty && s.failed) st = 'unsaved'
    else if ((s.dirty || s.inflight) && st === 'saved') st = 'saving'
  }
  saveStatus.value = st
}

export function session(path: string): Session {
  let s = sessions.get(path)
  if (!s) {
    const f = files.get(path)
    s = { path, text: f?.content ?? '', base: f ? f.hash : null, dirty: false }
    sessions.set(path, s)
  }
  return s
}

/** A note's latest text, unsaved edits included. */
export const noteText = (path: string) => sessions.get(path)?.text ?? files.get(path)?.content ?? ''

/** Replace a view's text with as small an edit as possible, so the cursor stays put. */
export function setViewText(view: EditorView, text: string) {
  const cur = view.state.doc.toString()
  if (cur === text) return
  view.dispatch({ changes: minimalChange(cur, text), annotations: [remoteEdit.of(true), Transaction.addToHistory.of(false)] })
}

/** The user edited `view`. */
export function localEdit(view: EditorView) {
  const path = liveViews.get(view)
  if (!path) return
  const s = session(path)
  s.text = view.state.doc.toString()
  s.dirty = true
  for (const [v, p] of liveViews) if (p === path && v !== view) setViewText(v, s.text)
  clearTimeout(s.timer)
  s.timer = setTimeout(() => save(s), 700)
  refreshStatus()
}

/** Set a note's text from code (link updates, restoring history) and save it. */
export function writeText(path: string, text: string, snapshot = false) {
  const s = session(path)
  s.text = text
  s.dirty = true
  for (const [v, p] of liveViews) if (p === path) setViewText(v, text)
  return save(s, snapshot)
}

async function save(s: Session, snapshot = false): Promise<void> {
  clearTimeout(s.timer)
  if (s.inflight) {
    await s.inflight
    return s.dirty ? save(s, snapshot) : undefined
  }
  if (!s.dirty) return
  const text = s.text
  s.inflight = (async () => {
    try {
      const r = await vault.saveNote(s.path, text, s.base, snapshot)
      s.base = r.hash
      s.failed = false
      if (s.text === text) s.dirty = false
      files.set(s.path, r)
      bump()
    } catch (e) {
      s.failed = true // until a save gets through (or a conflict copy holds the text)
      if (e instanceof ApiError && e.status === 409) await conflict(s, e.body?.current ?? null)
      // Deactivated: nothing can be saved, so don't keep retrying.
      else if (e instanceof ApiError && e.status === 403) errorToast(e)
      else {
        if (online.peek()) errorToast(e)
        s.timer = setTimeout(() => save(s), 5000)
      }
    }
  })()
  refreshStatus()
  try {
    await s.inflight
  } finally {
    s.inflight = undefined
    refreshStatus()
  }
}

/** Someone else changed the note under us: keep our text as a copy, show theirs. */
async function conflict(s: Session, current: FileEntry | null) {
  const name = `${stem(s.path)} (conflict ${formatDate(new Date(), 'YYYY-MM-DD HHmm')})`
  try {
    files.set(join(dirname(s.path), name + '.md'), await vault.saveNote(join(dirname(s.path), name + '.md'), s.text, null))
  } catch (e) {
    errorToast(e)
    return
  }
  if (current) files.set(current.path, current)
  s.text = current?.content ?? ''
  s.base = current?.hash ?? null
  s.dirty = s.failed = false
  for (const [v, p] of liveViews) if (p === s.path) setViewText(v, s.text)
  bump()
  toast(`"${stem(s.path)}" was changed elsewhere. Your version was kept as "${name}".`, 'error', 9000)
}

export async function saveAll() {
  await Promise.all([...sessions.values()].filter((s) => s.dirty || s.inflight).map((s) => save(s)))
}

export const hasUnsaved = () => [...sessions.values()].some((s) => s.dirty)

// ── changes from elsewhere ───────────────────────────────────────────────────

export function remoteChange(f: FileEntry) {
  const prev = files.get(f.path)
  files.set(f.path, f)
  const s = sessions.get(f.path)
  if (!s) return
  // Same text at a new version (it was renamed or moved): edits carry on from there.
  if (prev && s.base === prev.hash && f.content != null && f.content === prev.content) {
    s.base = f.hash
    return
  }
  if (!s.dirty && !s.inflight && f.hash !== s.base) {
    s.text = f.content ?? ''
    s.base = f.hash
    for (const [v, p] of liveViews) if (p === f.path) setViewText(v, s.text)
  }
}

export function remoteDelete(path: string) {
  for (const p of [...files.keys()]) if (within(p, path)) files.delete(p)
  for (const [p, s] of [...sessions]) {
    if (!within(p, path)) continue
    // Unsaved edits survive: the next save recreates the note.
    if (s.dirty) s.base = null
    else sessions.delete(p)
  }
}

export function remoteRename(from: string, to: string) {
  const map = (p: string) => to + p.slice(from.length)
  for (const [p, f] of [...files]) {
    if (!within(p, from)) continue
    files.delete(p)
    files.set(map(p), { ...f, path: map(p) })
  }
  for (const [p, s] of [...sessions]) {
    if (!within(p, from)) continue
    sessions.delete(p)
    s.path = map(p)
    sessions.set(s.path, s)
  }
  for (const [v, p] of liveViews) if (within(p, from)) liveViews.set(v, map(p))
}

/** Forget sessions nobody is looking at, so they pick up fresh text next time. */
export function dropIdleSessions(openPaths: Set<string>) {
  for (const [p, s] of sessions) if (!openPaths.has(p) && !s.dirty && !s.inflight) sessions.delete(p)
}
