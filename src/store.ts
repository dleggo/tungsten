// App-wide state. The vault itself lives in plain Maps (it can be big and is
// mutated in place); `vaultRev` is the signal that tells everything derived
// from it (link index, file tree, search) to recompute.
import { signal, computed } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { apiHooks } from './api'
import { dirname, isMobile } from './util'

export type FileEntry = { path: string; size: number; mtime: number; hash: string; content?: string }
export type Settings = {
  dailyFolder: string
  dailyFormat: string
  dailyTemplate: string
  templatesFolder: string
  attachmentsFolder: string
  newNoteFolder: string
}

export const files = new Map<string, FileEntry>()
export const explicitFolders = new Set<string>()
export const vaultRev = signal(0)
export const bump = () => void vaultRev.value++

export const settings = signal<Settings>({
  dailyFolder: 'Daily',
  dailyFormat: 'YYYY-MM-DD',
  dailyTemplate: 'Templates/Daily.md',
  templatesFolder: 'Templates',
  attachmentsFolder: 'attachments',
  newNoteFolder: '',
})

/** Every folder: the ones that exist on their own, plus every file's ancestors. */
export const allFolders = computed(() => {
  vaultRev.value
  const out = new Set(explicitFolders)
  for (const p of files.keys()) for (let d = dirname(p); d && !out.has(d); d = dirname(d)) out.add(d)
  return out
})

export type Account = { id: string; username: string; admin: boolean; active: boolean; created: number }

/** null until we know; false shows the sign-in screen. */
export const authed = signal<boolean | null>(null)
export const me = signal<Account | null>(null)
export const loaded = signal(false)
export const online = signal(navigator.onLine)
/** Edits need the server, and an account that hasn't been deactivated. */
export const writable = computed(() => online.value && me.value?.active !== false)
apiHooks.network = (up) => (online.value = up)
apiHooks.deactivated = () => me.value && me.value.active && (me.value = { ...me.value, active: false })
addEventListener('offline', () => (online.value = false))

// ── UI state ─────────────────────────────────────────────────────────────────

const stored = <T,>(key: string, fallback: T) => {
  const s = signal<T>(fallback)
  try {
    const v = localStorage.getItem('tungsten.' + key)
    if (v !== null) s.value = JSON.parse(v)
  } catch {}
  s.subscribe((v) => localStorage.setItem('tungsten.' + key, JSON.stringify(v)))
  return s
}

export const theme = stored<'dark' | 'light'>('theme', 'dark')
/** The typeface notes are written in. */
export const noteFont = stored<'sans' | 'serif'>('noteFont', 'sans')
export const leftOpen = stored('leftOpen', !isMobile())
export const rightOpen = stored('rightOpen', !isMobile())
export const leftView = stored<'files' | 'search'>('leftView', 'files')
export const rightView = stored<'backlinks' | 'graph'>('rightView', 'backlinks')
export const expanded = stored<string[]>('expanded', [])
export const searchQuery = signal('')
/** Bump to focus the search box (once the panel is showing). */
export const searchFocus = signal(0)
export const mobile = signal(isMobile())
matchMedia('(max-width: 760px)').addEventListener('change', (e) => {
  mobile.value = e.matches
  if (e.matches) leftOpen.value = rightOpen.value = false
})

// ── toasts & modals ──────────────────────────────────────────────────────────

export type Toast = { id: number; text: string; kind: 'info' | 'error' }
export const toasts = signal<Toast[]>([])
let toastId = 0
export function toast(text: string, kind: Toast['kind'] = 'info', ms = 3500) {
  const t = { id: ++toastId, text, kind }
  toasts.value = [...toasts.value, t]
  setTimeout(() => (toasts.value = toasts.value.filter((x) => x !== t)), ms)
}
export const errorToast = (e: unknown) => toast(e instanceof Error ? e.message : String(e), 'error')

/** One modal at a time; set to null to close. */
export const modal = signal<ComponentChildren | null>(null)
export const closeModal = () => (modal.value = null)
