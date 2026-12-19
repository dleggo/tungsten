// Every command the app offers, shared by the command palette and hotkeys.
import { h } from 'preact'
import { createNote, insertTemplate, logout, openDaily, templateFiles, expandTo, openLink } from './actions'
import { activeNote, activePath, closePane, layout, navigate, openGraph, openPath, recent, splitActive } from './layout'
import { closeModal, files, leftOpen, leftView, me, modal, rightOpen, rightView, theme, mobile, searchQuery } from './store'
import { basename, dirname, isMac, isNote, stem } from './util'
import { Picker, type PickItem } from './components/Modal'
import { Icon } from './components/Icon'
import { activeView } from './components/Panes'
import { showHistory } from './components/History'
import { pickMoveTarget, promptDelete, promptNewFolder, promptRename } from './components/FileTree'
import { showSettings } from './components/Settings'
import { exportVault, importFolder, showChangePassword, showTrash } from './components/Account'
import { showPeople } from './components/People'
import { focusSearch } from './components/Panels'

export type Command = { id: string; name: string; keys?: string; run: () => void; when?: () => boolean }

const focusTitle = () => {
  const t = document.querySelector('.pane.focused .inline-title, .pane .inline-title') as HTMLInputElement | null
  t?.focus()
  t?.select()
}

export const commands: Command[] = [
  { id: 'switcher', name: 'Go to file (quick switcher)', keys: 'Mod+O', run: () => openSwitcher() },
  { id: 'palette', name: 'Command palette', keys: 'Mod+P', run: () => openPalette() },
  {
    id: 'search',
    name: 'Search all notes',
    keys: 'Mod+Shift+F',
    run: () => {
      leftOpen.value = true
      leftView.value = 'search'
      focusSearch()
    },
  },
  { id: 'new-note', name: 'Create new note', keys: 'Alt+N', run: () => createNote() },
  { id: 'new-note-split', name: 'Create new note to the right', run: () => createNote({ split: true }) },
  { id: 'new-folder', name: 'Create new folder', run: () => promptNewFolder('') },
  { id: 'daily', name: 'Open today’s daily note', keys: 'Alt+D', run: () => openDaily() },
  { id: 'template', name: 'Insert template', keys: 'Alt+T', run: () => openTemplatePicker(), when: () => !!activeNote.value },
  { id: 'graph', name: 'Open graph view', keys: 'Mod+G', run: () => openGraph() },
  { id: 'local-graph', name: 'Show local graph', run: () => ((rightOpen.value = true), (rightView.value = 'graph')) },
  { id: 'backlinks', name: 'Show backlinks', run: () => ((rightOpen.value = true), (rightView.value = 'backlinks')) },
  { id: 'left', name: 'Toggle left sidebar', run: () => (leftOpen.value = !leftOpen.value) },
  { id: 'right', name: 'Toggle right sidebar', run: () => (rightOpen.value = !rightOpen.value) },
  { id: 'split', name: 'Split right', keys: 'Alt+\\', run: splitActive, when: () => !mobile.value },
  { id: 'close-pane', name: 'Close this pane', keys: 'Alt+W', run: () => closePane(), when: () => layout.value.panes.length > 1 && !mobile.value },
  { id: 'back', name: 'Navigate back', keys: isMac ? 'Mod+Alt+ArrowLeft' : 'Alt+ArrowLeft', run: () => navigate('back') },
  { id: 'forward', name: 'Navigate forward', keys: isMac ? 'Mod+Alt+ArrowRight' : 'Alt+ArrowRight', run: () => navigate('fwd') },
  { id: 'rename', name: 'Rename current file', keys: 'F2', run: () => (activeNote.value ? focusTitle() : activePath.value && promptRename(activePath.value)), when: () => !!activePath.value },
  { id: 'move', name: 'Move current file to another folder', run: () => pickMoveTarget(activePath.value!), when: () => !!activePath.value },
  { id: 'delete', name: 'Delete current file', run: () => promptDelete(activePath.value!), when: () => !!activePath.value },
  { id: 'history', name: 'Show version history of current note', run: () => showHistory(activeNote.value!), when: () => !!activeNote.value },
  {
    id: 'reveal',
    name: 'Reveal current file in file tree',
    run: () => {
      const p = activePath.value!
      expandTo(p)
      leftOpen.value = true
      leftView.value = 'files'
      requestAnimationFrame(() => document.querySelector('.tree-row.active')?.scrollIntoView({ block: 'center' }))
    },
    when: () => !!activePath.value,
  },
  { id: 'theme', name: 'Toggle light / dark theme', run: () => (theme.value = theme.value === 'dark' ? 'light' : 'dark') },
  { id: 'settings', name: 'Open settings', keys: 'Mod+,', run: () => showSettings() },
  { id: 'trash', name: 'Show recently deleted', run: () => showTrash() },
  { id: 'export', name: 'Export all notes as a zip', run: () => exportVault() },
  { id: 'import', name: 'Import a folder', run: () => importFolder() },
  { id: 'password', name: 'Change password', run: () => showChangePassword() },
  { id: 'people', name: 'Manage people', run: () => showPeople(), when: () => !!me.value?.admin && me.value.active },
  { id: 'logout', name: 'Sign out', run: () => logout() },
]

// ── hotkeys ──────────────────────────────────────────────────────────────────

const CODES: Record<string, string> = { '\\': 'Backslash', '[': 'BracketLeft', ']': 'BracketRight', ',': 'Comma', '.': 'Period' }

export function keyMatches(e: KeyboardEvent, keys: string) {
  const parts = keys.split('+')
  const key = parts.pop()!
  const mod = parts.includes('Mod')
  if (mod !== (isMac ? e.metaKey : e.ctrlKey) || (!isMac && e.metaKey) || parts.includes('Alt') !== e.altKey || parts.includes('Shift') !== e.shiftKey) return false
  if (/^[A-Za-z0-9]$/.test(key)) return e.code === (/\d/.test(key) ? 'Digit' : 'Key') + key.toUpperCase()
  if (CODES[key]) return e.code === CODES[key]
  return e.key === key
}

export const showKeys = (keys: string) =>
  keys
    .replaceAll('Mod', isMac ? '⌘' : 'Ctrl')
    .replaceAll('Alt', isMac ? '⌥' : 'Alt')
    .replaceAll('ArrowLeft', '←')
    .replaceAll('ArrowRight', '→')

export function handleHotkey(e: KeyboardEvent) {
  if (modal.peek() && e.key !== 'Escape') {
    // Let the palette re-open itself as the switcher and vice versa.
    if (!keyMatches(e, 'Mod+P') && !keyMatches(e, 'Mod+O')) return
  }
  for (const c of commands) {
    if (c.keys && keyMatches(e, c.keys) && (!c.when || c.when())) {
      e.preventDefault()
      e.stopPropagation()
      closeModal()
      c.run()
      return
    }
  }
  if (keyMatches(e, 'Mod+S')) e.preventDefault() // saving is automatic; don't open the browser's dialog
}

// ── pickers ──────────────────────────────────────────────────────────────────

let palette: unknown = null
/** Whether the command palette is the modal on screen (reading this subscribes to it). */
export const paletteOpen = () => modal.value != null && modal.value === palette

export function openPalette() {
  const items: PickItem[] = commands.filter((c) => !c.when || c.when()).map((c) => ({ key: c.id, label: c.name, hint: c.keys && showKeys(c.keys) }))
  modal.value = palette = h(Picker, {
    placeholder: 'Type a command…',
    items,
    onPick: (item) => {
      closeModal()
      commands.find((c) => c.id === item.key)?.run()
    },
  })
}

export function openSwitcher() {
  // Recently viewed first (not counting the one in front), then the rest by when they changed.
  const seen = recent.value.filter((p) => p !== activePath.value && files.has(p))
  const rest = [...files.keys()].filter((p) => !seen.includes(p)).sort((a, b) => (files.get(b)!.mtime ?? 0) - (files.get(a)!.mtime ?? 0))
  const paths = [...seen, ...rest]
  const items: PickItem[] = paths.map((p) => ({
    key: p,
    label: isNote(p) ? stem(p) : basename(p),
    detail: dirname(p) || undefined,
    icon: h(Icon, { name: isNote(p) ? 'file' : 'image', size: 16 }),
  }))
  modal.value = h(Picker, {
    placeholder: 'Find or create a note…',
    items,
    onPick: (item, e) => {
      closeModal()
      openPath(item.key, { split: e.split })
    },
    onCreate: (q, e) => {
      closeModal()
      openLink(q, null, e.split)
    },
    createLabel: (q) => `Create note “${q}”`,
    footer: h('span', null, `↑↓ to move · Enter to open · ${isMac ? 'Cmd' : 'Ctrl'}+Enter to the right`),
  })
}

export function openTemplatePicker() {
  const view = activeView()
  const list = templateFiles()
  if (!view) return
  if (!list.length) {
    modal.value = h(Picker, { placeholder: 'No templates yet. Add notes to your templates folder (see Settings).', items: [], onPick: () => {} })
    return
  }
  modal.value = h(Picker, {
    placeholder: 'Insert template…',
    items: list.map((p) => ({ key: p, label: stem(p), icon: h(Icon, { name: 'template', size: 16 }) })),
    onPick: (item) => {
      closeModal()
      insertTemplate(item.key, view)
    },
  })
}

/** Clicking a #tag searches for it. */
export function searchTag(tag: string) {
  searchQuery.value = tag
  leftOpen.value = true
  leftView.value = 'search'
}
