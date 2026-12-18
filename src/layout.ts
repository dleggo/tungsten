// Tabs and panes. Up to two panes side by side, each with its own tabs; each
// tab remembers its own back/forward history like a browser tab.
import { computed, signal } from '@preact/signals'
import { isNote, within } from './util'
import { leftOpen, mobile, rightOpen } from './store'

export type Tab = { id: string; kind: 'note' | 'file' | 'graph'; path?: string; back: string[]; fwd: string[] }
export type Pane = { id: string; tabs: Tab[]; active: number }
export type Layout = { panes: Pane[]; active: number }
/** Where to put the cursor once a note opens. */
export type Jump = { line?: number; heading?: string; query?: string; focusTitle?: boolean }

const uid = () => Math.random().toString(36).slice(2, 10)
const newPane = (): Pane => ({ id: uid(), tabs: [], active: 0 })

function load(): Layout {
  try {
    const l = JSON.parse(localStorage.getItem('tungsten.layout') ?? '')
    if (Array.isArray(l?.panes) && l.panes.length) return l
  } catch {}
  return { panes: [newPane()], active: 0 }
}

export const layout = signal<Layout>(load())
layout.subscribe((l) => localStorage.setItem('tungsten.layout', JSON.stringify(l)))

/** Pending cursor moves, keyed by tab id; `jumpTick` wakes the editor. */
export const jumps = new Map<string, Jump>()
export const jumpTick = signal(0)

function update(fn: (l: Layout) => void) {
  const l: Layout = structuredClone(layout.peek())
  fn(l)
  // Empty panes collapse, but there is always at least one.
  const focused = l.panes[l.active]
  const kept = l.panes.filter((p) => p.tabs.length)
  l.panes = kept.length ? kept : [l.panes[0] ?? newPane()]
  l.active = Math.max(0, l.panes.indexOf(focused))
  for (const p of l.panes) p.active = Math.min(Math.max(p.active, 0), Math.max(p.tabs.length - 1, 0))
  layout.value = l
}

export const activePane = computed(() => {
  const l = layout.value
  return l.panes[mobile.value ? Math.min(l.active, l.panes.length - 1) : l.active]
})
export const activeTab = computed<Tab | undefined>(() => activePane.value.tabs[activePane.value.active])
export const activePath = computed(() => activeTab.value?.path ?? null)
export const activeNote = computed(() => (activeTab.value?.kind === 'note' ? activeTab.value.path! : null))

export type OpenOptions = { newTab?: boolean; split?: boolean; jump?: Jump }

export function openPath(path: string, opts: OpenOptions = {}) {
  const kind = isNote(path) ? 'note' : 'file'
  let tabId = ''
  update((l) => {
    let pi = l.active
    if (opts.split && !mobile.peek()) {
      if (l.panes.length < 2) l.panes.push(newPane())
      pi = l.active === 0 ? 1 : 0
    }
    const pane = l.panes[pi]
    const cur = pane.tabs[pane.active]
    const existing = pane.tabs.findIndex((t) => t.path === path)
    if (existing >= 0 && !opts.newTab) {
      pane.active = existing
    } else if (opts.newTab || opts.split || !cur || cur.kind === 'graph') {
      pane.tabs.splice(cur ? pane.active + 1 : 0, 0, { id: uid(), kind, path, back: [], fwd: [] })
      pane.active = cur ? pane.active + 1 : 0
    } else if (cur.path !== path) {
      if (cur.path) cur.back.push(cur.path)
      cur.fwd = []
      cur.kind = kind
      cur.path = path
    }
    tabId = pane.tabs[pane.active].id
    l.active = pi
  })
  if (opts.jump) jumps.set(tabId, opts.jump)
  jumpTick.value++
  if (mobile.peek()) leftOpen.value = rightOpen.value = false
}

export function openGraph() {
  update((l) => {
    const pane = l.panes[l.active]
    const at = pane.tabs.findIndex((t) => t.kind === 'graph')
    if (at >= 0) pane.active = at
    else {
      pane.tabs.splice(pane.active + 1, 0, { id: uid(), kind: 'graph', back: [], fwd: [] })
      pane.active = pane.tabs.length === 1 ? 0 : pane.active + 1
    }
  })
}

export function activate(pi: number, ti: number) {
  update((l) => {
    l.active = pi
    l.panes[pi].active = ti
  })
}

export function focusPane(pi: number) {
  if (layout.peek().active !== pi) update((l) => void (l.active = pi))
}

export function closeTab(pi = layout.peek().active, ti = layout.peek().panes[pi]?.active ?? 0) {
  update((l) => {
    const pane = l.panes[pi]
    if (!pane) return
    pane.tabs.splice(ti, 1)
    if (pane.active >= ti && pane.active > 0) pane.active--
    if (!pane.tabs.length && l.panes.length > 1) {
      l.panes.splice(pi, 1)
      l.active = 0
    }
  })
}

export function closeOtherTabs(pi: number, ti: number) {
  update((l) => {
    l.panes[pi].tabs = [l.panes[pi].tabs[ti]]
    l.panes[pi].active = 0
  })
}

export function moveTab(pi: number, ti: number, toPane: number, toIndex: number) {
  update((l) => {
    const [tab] = l.panes[pi].tabs.splice(ti, 1)
    if (!tab) return
    if (!l.panes[toPane]) l.panes.push(newPane())
    const dest = l.panes[toPane] ?? l.panes[l.panes.length - 1]
    const at = Math.min(pi === toPane && toIndex > ti ? toIndex - 1 : toIndex, dest.tabs.length)
    dest.tabs.splice(at, 0, tab)
    dest.active = at
    if (l.panes[pi].active >= l.panes[pi].tabs.length) l.panes[pi].active = l.panes[pi].tabs.length - 1
    l.active = l.panes.indexOf(dest)
    if (!l.panes[pi].tabs.length && l.panes.length > 1) {
      l.panes.splice(pi, 1)
      l.active = l.panes.indexOf(dest)
    }
  })
}

export function splitActive() {
  const tab = activeTab.peek()
  if (tab?.path) openPath(tab.path, { split: true })
  else if (tab?.kind === 'graph') {
    update((l) => {
      if (l.panes.length < 2) l.panes.push(newPane())
      const other = l.active === 0 ? 1 : 0
      l.panes[other].tabs.push({ id: uid(), kind: 'graph', back: [], fwd: [] })
      l.panes[other].active = l.panes[other].tabs.length - 1
      l.active = other
    })
  }
}

export function navigate(dir: 'back' | 'fwd') {
  update((l) => {
    const tab = l.panes[l.active].tabs[l.panes[l.active].active]
    if (!tab) return
    const from = dir === 'back' ? tab.back : tab.fwd
    const to = dir === 'back' ? tab.fwd : tab.back
    const path = from.pop()
    if (!path) return
    if (tab.path) to.push(tab.path)
    tab.path = path
    tab.kind = isNote(path) ? 'note' : 'file'
  })
}

export function cycleTab(step: number) {
  update((l) => {
    const pane = l.panes[l.active]
    if (pane.tabs.length) pane.active = (pane.active + step + pane.tabs.length) % pane.tabs.length
  })
}

/** After a rename or move, point every tab and history entry at the new path. */
export function retarget(from: string, to: string) {
  const map = (p: string) => (within(p, from) ? to + p.slice(from.length) : p)
  update((l) => {
    for (const pane of l.panes)
      for (const tab of pane.tabs) {
        if (tab.path) tab.path = map(tab.path)
        tab.back = tab.back.map(map)
        tab.fwd = tab.fwd.map(map)
      }
  })
}

/** After a delete, close tabs showing it and forget it in histories. */
export function forgetPath(path: string) {
  update((l) => {
    for (const pane of l.panes) {
      pane.tabs = pane.tabs.filter((t) => !t.path || !within(t.path, path))
      for (const tab of pane.tabs) {
        tab.back = tab.back.filter((p) => !within(p, path))
        tab.fwd = tab.fwd.filter((p) => !within(p, path))
      }
    }
  })
}

/** Drop tabs whose files no longer exist (e.g. deleted while the app was closed). */
export function pruneMissing(exists: (path: string) => boolean) {
  update((l) => {
    for (const pane of l.panes) {
      pane.tabs = pane.tabs.filter((t) => t.kind === 'graph' || (t.path && exists(t.path)))
      for (const tab of pane.tabs) {
        tab.back = tab.back.filter(exists)
        tab.fwd = tab.fwd.filter(exists)
      }
    }
  })
}
