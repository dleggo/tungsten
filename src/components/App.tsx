import { useEffect, useRef, useState } from 'preact/hooks'
import { api, ApiError } from '../api'
import { connectEvents, createNote, loadVault, openDaily } from '../actions'
import { handleHotkey, openPalette } from '../commands'
import { activeNote, openGraph } from '../layout'
import { linkIndex } from '../links'
import { noteText, saveStatus } from '../notes'
import { authed, leftOpen, leftView, loaded, mobile, modal, online, rightOpen, rightView, theme, toasts } from '../store'
import { ContextMenu } from './ContextMenu'
import { FileTree, promptNewFolder } from './FileTree'
import { Graph } from './Graph'
import { Icon } from './Icon'
import { BacklinksPanel, focusSearch, SearchPanel } from './Panels'
import { Panes } from './Panes'
import { showSettings } from './Settings'

function Login() {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: Event) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.login(password)
      authed.value = true
      if (await loadVault()) connectEvents()
    } catch (err) {
      setError(err instanceof ApiError && err.status === 0 ? 'Can’t reach the server.' : (err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="login">
      <form class="login-card" onSubmit={submit}>
        <img src="/icons/icon.svg" alt="" width={56} height={56} />
        <h1>Tungsten</h1>
        <input class="text-input" type="password" placeholder="Password" autoComplete="current-password" autofocus value={password} onInput={(e) => setPassword(e.currentTarget.value)} />
        {error && <div class="login-error">{error}</div>}
        <button class="btn btn-accent" disabled={busy || !password}>
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </form>
    </div>
  )
}

function Ribbon() {
  const toggle = (view: 'files' | 'search') => {
    if (leftOpen.value && leftView.value === view) leftOpen.value = false
    else {
      leftOpen.value = true
      leftView.value = view
      if (view === 'search') focusSearch()
    }
  }
  return (
    <nav class="ribbon">
      <button class={'icon-btn' + (leftOpen.value && leftView.value === 'files' ? ' on' : '')} title="Files" onClick={() => toggle('files')}>
        <Icon name="files" />
      </button>
      <button class={'icon-btn' + (leftOpen.value && leftView.value === 'search' ? ' on' : '')} title="Search (Ctrl+Shift+F)" onClick={() => toggle('search')}>
        <Icon name="search" />
      </button>
      <button class="icon-btn" title="Graph view (Ctrl+G)" onClick={openGraph}>
        <Icon name="graph" />
      </button>
      <button class="icon-btn" title="Today’s daily note (Alt+D)" onClick={() => openDaily()}>
        <Icon name="calendar" />
      </button>
      <button class="icon-btn" title="Command palette (Ctrl+P)" onClick={openPalette}>
        <Icon name="command" />
      </button>
      <div class="spacer" />
      <button class="icon-btn" title="Toggle theme" onClick={() => (theme.value = theme.value === 'dark' ? 'light' : 'dark')}>
        <Icon name={theme.value === 'dark' ? 'sun' : 'moon'} />
      </button>
      <button class="icon-btn" title="Settings (Ctrl+,)" onClick={showSettings}>
        <Icon name="settings" />
      </button>
    </nav>
  )
}

function LeftSidebar() {
  return (
    <aside class="sidebar left">
      <div class="sidebar-head">
        {mobile.value ? (
          <div class="segmented">
            <button class={leftView.value === 'files' ? 'on' : ''} onClick={() => (leftView.value = 'files')}>
              Files
            </button>
            <button class={leftView.value === 'search' ? 'on' : ''} onClick={() => ((leftView.value = 'search'), focusSearch())}>
              Search
            </button>
          </div>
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
          <button class="icon-btn" title="Hide sidebar" onClick={() => (leftOpen.value = false)}>
            <Icon name={mobile.value ? 'x' : 'panel-left'} />
          </button>
        </div>
      </div>
      {leftView.value === 'files' ? <FileTree /> : <SearchPanel />}
    </aside>
  )
}

function RightSidebar() {
  return (
    <aside class="sidebar right">
      <div class="sidebar-head">
        <div class="segmented">
          <button class={rightView.value === 'backlinks' ? 'on' : ''} onClick={() => (rightView.value = 'backlinks')}>
            Backlinks
          </button>
          <button class={rightView.value === 'graph' ? 'on' : ''} onClick={() => (rightView.value = 'graph')}>
            Local graph
          </button>
        </div>
        <button class="icon-btn" title="Hide sidebar" onClick={() => (rightOpen.value = false)}>
          <Icon name={mobile.value ? 'x' : 'panel-right'} />
        </button>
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
          const w = side === 'left' ? ev.clientX - (el.parentElement!.querySelector('.ribbon')?.getBoundingClientRect().right ?? 0) : innerWidth - ev.clientX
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

  useEffect(() => {
    for (const side of ['left', 'right']) {
      const w = localStorage.getItem(`tungsten.${side}Width`)
      if (w) document.documentElement.style.setProperty(`--${side}-width`, w + 'px')
    }
    addEventListener('keydown', handleHotkey, true)
    loadVault().then(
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

  if (authed.value === false) return <Login />
  if (!loaded.value) return <div class="loading">{online.value ? 'Loading…' : 'Offline, and this device has no saved copy of your notes yet.'}</div>

  const m = mobile.value
  return (
    <div class={'app' + (leftOpen.value ? ' left-open' : '') + (rightOpen.value ? ' right-open' : '') + (m ? ' mobile' : '')}>
      {!m && <Ribbon />}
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
