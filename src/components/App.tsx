import { useEffect, useRef } from 'preact/hooks'
import { connectEvents, createNote, dailyPath, loadVault, openDaily } from '../actions'
import { handleHotkey, openPalette, paletteOpen } from '../commands'
import { activeNote, activePlace, openGraph } from '../layout'
import { linkIndex } from '../links'
import { noteText, saveStatus } from '../notes'
import { resume } from '../session'
import { authed, leftOpen, leftView, loaded, me, mobile, modal, noteFont, online, rightOpen, rightView, theme, toasts } from '../store'
import { Auth } from './Auth'
import { ContextMenu } from './ContextMenu'
import { FileTree, promptNewFolder } from './FileTree'
import { Graph } from './Graph'
import { Icon } from './Icon'
import { BacklinksPanel, focusSearch, SearchPanel } from './Panels'
import { Panes } from './Panes'
import { Segmented } from './Segmented'
import { showSettings } from './Settings'

const toggleLeft = (view: 'files' | 'search') => {
  if (leftOpen.value && leftView.value === view) leftOpen.value = false
  else {
    leftOpen.value = true
    leftView.value = view
    if (view === 'search') focusSearch()
  }
}

/** What the left sidebar shows: a segmented control of icons, with the same liquid-glass
 *  pill as the others. Pressing the view already in front hides the sidebar. */
function ViewSwitch() {
  return (
    <Segmented
      class="seg-icons"
      label="Sidebar"
      options={[
        { value: 'files', label: <Icon name="files" />, title: 'Files' },
        { value: 'search', label: <Icon name="search" />, title: 'Search (Ctrl+Shift+F)' },
      ]}
      value={leftView.value}
      onChange={(v) => {
        leftView.value = v
        if (v === 'search') focusSearch()
      }}
      onReselect={() => (leftOpen.value = false)}
    />
  )
}

/** The same two views in the rail, with the sidebar hidden: the same track, upright, with
 *  no pill, since neither view is in front. */
function RailViews() {
  return (
    <div class="view-tabs" role="group" aria-label="Sidebar">
      <button class="icon-btn" title="Files" onClick={() => toggleLeft('files')}>
        <Icon name="files" />
      </button>
      <button class="icon-btn" title="Search (Ctrl+Shift+F)" onClick={() => toggleLeft('search')}>
        <Icon name="search" />
      </button>
    </div>
  )
}

/** Commands everyone reaches for. They show what's in front by tint alone, never a pill,
 *  so they don't read as more positions of the view switch. */
function ActionButtons() {
  return (
    <>
      <button class={'icon-btn' + (activePlace.value?.kind === 'graph' ? ' on' : '')} title="Graph view (Ctrl+G)" onClick={openGraph}>
        <Icon name="graph" />
      </button>
      <button class={'icon-btn' + (activeNote.value === dailyPath() ? ' on' : '')} title="Today’s daily note (Alt+D)" onClick={() => openDaily()}>
        <Icon name="calendar" />
      </button>
      <button class={'icon-btn' + (paletteOpen() ? ' on' : '')} title="Command palette (Ctrl+P)" onClick={openPalette}>
        <Icon name="command" />
      </button>
    </>
  )
}

/** Theme and settings: at the foot of the left sidebar. */
function PrefButtons() {
  return (
    <>
      <button class="icon-btn" title="Toggle theme" onClick={() => (theme.value = theme.value === 'dark' ? 'light' : 'dark')}>
        <Icon name={theme.value === 'dark' ? 'sun' : 'moon'} />
      </button>
      <button class="icon-btn" title="Settings (Ctrl+,)" onClick={showSettings}>
        <Icon name="settings" />
      </button>
    </>
  )
}

/** With the left sidebar hidden, the same buttons stay reachable in a narrow rail. */
function Rail() {
  return (
    <nav class="rail">
      <RailViews />
      <ActionButtons />
      <div class="spacer" />
      <PrefButtons />
    </nav>
  )
}

function LeftSidebar() {
  return (
    <aside class="sidebar left">
      {!mobile.value && (
        <nav class="sidebar-nav">
          <ViewSwitch />
          <div class="spacer" />
          <ActionButtons />
        </nav>
      )}
      <div class="sidebar-head">
        {mobile.value ? (
          <Segmented
            label="Sidebar"
            options={[
              { value: 'files', label: 'Files' },
              { value: 'search', label: 'Search' },
            ]}
            value={leftView.value}
            onChange={(v) => {
              leftView.value = v
              if (v === 'search') focusSearch()
            }}
          />
        ) : (
          <span class="sidebar-title">{leftView.value === 'files' ? 'Files' : 'Search'}</span>
        )}
        <div class="sidebar-actions">
          {leftView.value === 'files' && (
            <>
              <button class="icon-btn" title="New note (Alt+N)" onClick={() => createNote()}>
                <Icon name="file-plus" />
              </button>
              <button class="icon-btn" title="New folder" onClick={() => promptNewFolder('')}>
                <Icon name="folder-plus" />
              </button>
            </>
          )}
          {mobile.value && (
            <>
              <button class="icon-btn" title="Today’s note" onClick={() => ((leftOpen.value = false), openDaily())}>
                <Icon name="calendar" />
              </button>
              <button class="icon-btn" title="Graph" onClick={() => ((leftOpen.value = false), openGraph())}>
                <Icon name="graph" />
              </button>
              <button class="icon-btn" title="Settings" onClick={showSettings}>
                <Icon name="settings" />
              </button>
            </>
          )}
          {mobile.value && (
            <button class="icon-btn" title="Hide sidebar" onClick={() => (leftOpen.value = false)}>
              <Icon name="x" />
            </button>
          )}
        </div>
      </div>
      {leftView.value === 'files' ? <FileTree /> : <SearchPanel />}
      {!mobile.value && (
        <footer class="sidebar-foot">
          <PrefButtons />
        </footer>
      )}
    </aside>
  )
}

function RightSidebar() {
  return (
    <aside class="sidebar right">
      <div class="sidebar-head">
        <Segmented
          label="Right sidebar"
          options={[
            { value: 'backlinks', label: 'Backlinks' },
            { value: 'graph', label: 'Local graph' },
          ]}
          value={rightView.value}
          onChange={(v) => (rightView.value = v)}
        />
        {mobile.value && (
          <button class="icon-btn" title="Hide sidebar" onClick={() => (rightOpen.value = false)}>
            <Icon name="x" />
          </button>
        )}
      </div>
      {rightView.value === 'backlinks' ? <BacklinksPanel /> : <Graph local center={activeNote.value} />}
    </aside>
  )
}

function StatusBar() {
  const path = activeNote.value
  void saveStatus.value
  const text = path ? noteText(path) : ''
  const words = text.match(/[\p{L}\p{N}'’-]+/gu)?.length ?? 0
  const backlinks = path ? new Set((linkIndex.value.incoming.get(path) ?? []).map((b) => b.source)).size : 0
  return (
    <footer class="status-bar">
      {!online.value && (
        <span class="status-offline">
          <Icon name="offline" size={13} /> Offline · read-only
        </span>
      )}
      {online.value && me.value?.active === false && (
        <span class="status-offline" title="An admin deactivated this account. Your notes are all here; you can read and export them, but not change them.">
          Account deactivated · read-only
        </span>
      )}
      <span class="spacer" />
      {path && (
        <>
          <span>
            {backlinks} backlink{backlinks === 1 ? '' : 's'}
          </span>
          <span>
            {words.toLocaleString()} word{words === 1 ? '' : 's'}
          </span>
          <span>{text.length.toLocaleString()} characters</span>
        </>
      )}
      <span class={'save-' + saveStatus.value}>{saveStatus.value === 'saved' ? 'Saved' : saveStatus.value === 'saving' ? 'Saving…' : 'Unsaved'}</span>
    </footer>
  )
}

function Toasts() {
  return (
    <div class="toasts">
      {toasts.value.map((t) => (
        <div key={t.id} class={'toast ' + t.kind}>
          {t.text}
        </div>
      ))}
    </div>
  )
}

/** Drag the edge of a sidebar to resize it. */
function Resizer({ side }: { side: 'left' | 'right' }) {
  const ref = useRef<HTMLDivElement>(null)
  return (
    <div
      ref={ref}
      class={'resizer ' + side}
      onPointerDown={(e) => {
        const el = ref.current!
        el.setPointerCapture(e.pointerId)
        const root = document.documentElement
        const move = (ev: PointerEvent) => {
          const w = side === 'left' ? ev.clientX - (el.parentElement!.querySelector('.sidebar.left')?.getBoundingClientRect().left ?? 0) : innerWidth - ev.clientX
          const px = Math.max(180, Math.min(600, w))
          root.style.setProperty(`--${side}-width`, px + 'px')
          localStorage.setItem(`tungsten.${side}Width`, String(px))
        }
        const up = () => {
          el.removeEventListener('pointermove', move)
          el.removeEventListener('pointerup', up)
        }
        el.addEventListener('pointermove', move)
        el.addEventListener('pointerup', up)
      }}
    />
  )
}

export function App() {
  useEffect(() => {
    document.documentElement.dataset.theme = theme.value
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme.value === 'dark' ? '#1e1e1e' : '#ffffff')
  }, [theme.value])
  useEffect(() => void (document.documentElement.dataset.noteFont = noteFont.value), [noteFont.value])

  useEffect(() => {
    for (const side of ['left', 'right']) {
      const w = localStorage.getItem(`tungsten.${side}Width`)
      if (w) document.documentElement.style.setProperty(`--${side}-width`, w + 'px')
    }
    addEventListener('keydown', handleHotkey, true)
    // An invite link shows the sign-up screen even on a device someone's signed in on.
    const inviting = /[#&]invite=/.test(location.hash)
    ;(inviting ? Promise.resolve(false) : resume())
      .then((unlocked) => {
        if (!unlocked) return void (authed.value = false)
        return loadVault()
      })
      .then(
      (ok) => {
        if (!ok) return
        connectEvents()
        // The "Today's note" shortcut on the installed app's icon.
        if (new URLSearchParams(location.search).has('daily')) {
          history.replaceState(null, '', '/')
          openDaily()
        }
      },
      () => {}, // offline with nothing cached: the loading screen says so
    )
    return () => removeEventListener('keydown', handleHotkey, true)
  }, [])

  if (authed.value === false) return <Auth />
  if (authed.value === null && !loaded.value) return <div class="loading">Unlocking…</div>
  if (!loaded.value) return <div class="loading">{online.value ? 'Loading…' : 'Offline, and this device has no saved copy of your notes yet.'}</div>

  const m = mobile.value
  return (
    <div class={'app' + (leftOpen.value ? ' left-open' : '') + (rightOpen.value ? ' right-open' : '') + (m ? ' mobile' : '')}>
      {!m && !leftOpen.value && <Rail />}
      {leftOpen.value && <LeftSidebar />}
      {leftOpen.value && !m && <Resizer side="left" />}
      <main class="workspace">
        <Panes />
      </main>
      {rightOpen.value && !m && <Resizer side="right" />}
      {rightOpen.value && <RightSidebar />}
      {m && (leftOpen.value || rightOpen.value) && <div class="scrim" onClick={() => (leftOpen.value = rightOpen.value = false)} />}
      <StatusBar />
      <Toasts />
      <ContextMenu />
      {modal.value}
    </div>
  )
}
