// Panes: one, or two side by side. Each shows one place (a note, another file, or the
// graph) and remembers where it has been, with back and forward like a browser.
import { computed, signal } from '@preact/signals'
import { isNote, within } from './util'
import { leftOpen, mobile, rightOpen } from './store'

export type Place = { kind: 'note' | 'file' | 'graph'; path?: string }
export type Pane = { id: string; place: Place | null; back: Place[]; fwd: Place[] }
export type Layout = { panes: Pane[]; active: number }
/** Where to put the cursor once a note opens. */
export type Jump = { line?: number; heading?: string; query?: string; focusTitle?: boolean }

const uid = () => Math.random().toString(36).slice(2, 10)
const newPane = (): Pane => ({ id: uid(), place: null, back: [], fwd: [] })
const placeOf = (path: string): Place => ({ kind: isNote(path) ? 'note' : 'file', path })
const same = (a: Place | null, b: Place | null) => a?.kind === b?.kind && a?.path === b?.path

/** Reads the saved layout, including one saved by the old tabbed version (each pane keeps the tab that was in front). */
function load(): Layout {
  try {
    const l = JSON.parse(localStorage.getItem('tungsten.layout') ?? '')
    if (!Array.isArray(l?.panes) || !l.panes.length) throw 0
    const history = (h: unknown) => (Array.isArray(h) ? h.map((x) => (typeof x === 'string' ? placeOf(x) : x)).filter((x) => x?.kind) : [])
    const panes: Pane[] = l.panes.map((p: any) => {
      const t = Array.isArray(p.tabs) ? p.tabs[p.active] : p
      const place = Array.isArray(p.tabs) ? (t ? { kind: t.kind, path: t.path } : null) : (p.place ?? null)
      return { id: String(p.id ?? uid()), place, back: history(t?.back), fwd: history(t?.fwd) }
    })
    return { panes, active: Math.min(Math.max(0, l.active | 0), panes.length - 1) }
  } catch {}
  return { panes: [newPane()], active: 0 }
}

export const layout = signal<Layout>(load())
layout.subscribe((l) => localStorage.setItem('tungsten.layout', JSON.stringify(l)))

/** Pending cursor moves, keyed by pane id; `jumpTick` wakes the editor. */
export const jumps = new Map<string, Jump>()
export const jumpTick = signal(0)

function update(fn: (l: Layout) => void) {
  const l: Layout = structuredClone(layout.peek())
  fn(l)
  // Empty panes collapse, but there is always at least one.
  const focused = l.panes[l.active]
  const kept = l.panes.filter((p) => p.place)
  l.panes = kept.length ? kept : [l.panes[0] ?? newPane()]
  l.active = Math.max(0, l.panes.indexOf(focused))
  layout.value = l
}

/** Shows `place` in `pane`, leaving what was there in its back history. */
function go(pane: Pane, place: Place) {
  if (same(pane.place, place)) return
  if (pane.place) pane.back.push(pane.place)
  pane.fwd = []
  pane.place = place
}

/** What was there before, after `gone` places were removed from a pane's history. */
function fallBack(pane: Pane, gone: (p: Place) => boolean) {
  pane.back = pane.back.filter((p) => !gone(p))
  pane.fwd = pane.fwd.filter((p) => !gone(p))
  if (pane.place && gone(pane.place)) pane.place = pane.back.pop() ?? null
}

export const activePane = computed(() => {
  const l = layout.value
  return l.panes[mobile.value ? Math.min(l.active, l.panes.length - 1) : l.active]
})
export const activePlace = computed(() => activePane.value.place)
export const activePath = computed(() => activePlace.value?.path ?? null)
export const activeNote = computed(() => (activePlace.value?.kind === 'note' ? activePlace.value.path! : null))

/** split: show it in the other pane (making one if needed) rather than this one. */
export type OpenOptions = { split?: boolean; jump?: Jump }

export function openPath(path: string, opts: OpenOptions = {}) {
  let paneId = ''
  update((l) => {
    let pi = l.active
    if (opts.split && !mobile.peek()) {
      if (l.panes.length < 2) l.panes.push(newPane())
      pi = l.active === 0 ? 1 : 0
    }
    go(l.panes[pi], placeOf(path))
    paneId = l.panes[pi].id
    l.active = pi
  })
  if (opts.jump) jumps.set(paneId, opts.jump)
  jumpTick.value++
  if (mobile.peek()) leftOpen.value = rightOpen.value = false
}

export function openGraph() {
  update((l) => go(l.panes[l.active], { kind: 'graph' }))
  if (mobile.peek()) leftOpen.value = rightOpen.value = false
}

export function focusPane(pi: number) {
  if (layout.peek().active !== pi) update((l) => void (l.active = pi))
}

/** Closes a split pane, leaving the other. */
export function closePane(pi = layout.peek().active) {
  update((l) => {
    if (l.panes.length < 2) return
    l.panes.splice(pi, 1)
    l.active = 0
  })
}

/** Shows what's in this pane in the other one too. */
export function splitActive() {
  const place = activePlace.peek()
  if (!place) return
  if (place.path) return openPath(place.path, { split: true })
  update((l) => {
    if (l.panes.length < 2) l.panes.push(newPane())
    l.active = l.active === 0 ? 1 : 0
    go(l.panes[l.active], place)
  })
}

export function navigate(dir: 'back' | 'fwd') {
  update((l) => {
    const pane = l.panes[l.active]
    const from = dir === 'back' ? pane.back : pane.fwd
    const to = dir === 'back' ? pane.fwd : pane.back
    const place = from.pop()
    if (!place) return
    if (pane.place) to.push(pane.place)
    pane.place = place
  })
}

/** After a rename or move, point every pane and history entry at the new path. */
export function retarget(from: string, to: string) {
  const map = (p: Place): Place => (p.path && within(p.path, from) ? placeOf(to + p.path.slice(from.length)) : p)
  update((l) => {
    for (const pane of l.panes) {
      if (pane.place) pane.place = map(pane.place)
      pane.back = pane.back.map(map)
      pane.fwd = pane.fwd.map(map)
    }
  })
  recent.value = recent.value.map((p) => (within(p, from) ? to + p.slice(from.length) : p))
}

/** After a delete, forget it: a pane showing it goes back to what it showed before. */
export function forgetPath(path: string) {
  update((l) => l.panes.forEach((pane) => fallBack(pane, (p) => !!p.path && within(p.path, path))))
  recent.value = recent.value.filter((p) => !within(p, path))
}

/** Forget files that no longer exist (e.g. deleted while the app was closed). */
export function pruneMissing(exists: (path: string) => boolean) {
  update((l) => l.panes.forEach((pane) => fallBack(pane, (p) => !!p.path && !exists(p.path))))
  recent.value = recent.value.filter(exists)
}

// ── recently viewed ──────────────────────────────────────────────────────────

/** Files most recently in front, newest first: the quick switcher offers them first. */
export const recent = signal<string[]>(
  (() => {
    try {
      const r = JSON.parse(localStorage.getItem('tungsten.recent') ?? '[]')
      return Array.isArray(r) ? r.filter((p) => typeof p === 'string') : []
    } catch {
      return []
    }
  })(),
)
recent.subscribe((r) => localStorage.setItem('tungsten.recent', JSON.stringify(r)))
layout.subscribe((l) => {
  const path = l.panes[l.active]?.place?.path
  if (path && recent.peek()[0] !== path) recent.value = [path, ...recent.peek().filter((p) => p !== path)].slice(0, 30)
})
