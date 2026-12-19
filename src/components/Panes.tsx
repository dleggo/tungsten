// Panes, their tab bars, and what a tab shows: a note (live editor), the
// graph, or another file (image, PDF, audio...).
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { createNote, openDaily, renamePath, requireWritable } from '../actions'
import { createEditorState, readOnly, refreshPreview, remoteEdit, setNotePath } from '../editor/setup'
import { activate, closeOtherTabs, closeTab, focusPane, jumps, jumpTick, layout, moveTab, navigate, openPath, splitActive, type Pane, type Tab } from '../layout'
import { headingLine } from '../links'
import { liveViews, session } from '../notes'
import { parseQuery } from '../search'
import { files, leftOpen, mobile, rightOpen, toast, vaultRev, writable } from '../store'
import { BAD_NAME_CHARS, basename, dirname, extOf, isImage, isNote, join, minimalChange, stem } from '../util'
import { openMenu } from './ContextMenu'
import { pickMoveTarget, promptDelete } from './FileTree'
import { Graph } from './Graph'
import { showHistory } from './History'
import { Icon } from './Icon'
import { openSwitcher } from '../commands'
import { fileUrl } from '../vault'

/** Editor state per tab (undo history, cursor), kept while the tab shows something else. */
const tabStates = new Map<string, { state: EditorState; scroll: number }>()
/** The editor in each pane, for commands that act on "the current editor". */
export const paneViews = new Map<string, EditorView>()

export function activeView(): EditorView | null {
  const l = layout.value
  const pane = l.panes[l.active]
  return (pane && paneViews.get(pane.id)) ?? null
}

const tabTitle = (t: Tab) => (t.kind === 'graph' ? 'Graph' : t.path ? (isNote(t.path) ? stem(t.path) : basename(t.path)) : 'New tab')

// ── the tab bar ──────────────────────────────────────────────────────────────

const TAB_TYPE = 'text/x-tungsten-tab'

function TabBar({ pane, index, last }: { pane: Pane; index: number; last: boolean }) {
  const track = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const shown = useRef<string | null>(null)
  const drop = (e: DragEvent, at: number) => {
    const data = e.dataTransfer?.getData(TAB_TYPE)
    if (!data) return
    e.preventDefault()
    e.stopPropagation()
    const [pi, ti] = data.split(':').map(Number)
    moveTab(pi, ti, index, at)
  }
  const allowDrop = (e: DragEvent) => e.dataTransfer?.types.includes(TAB_TYPE) && e.preventDefault()

  // The open tab sits under a pill that slides to whichever tab is opened, lifting into
  // glass for a moment on the way (as the tab bars of macOS 27 do).
  const place = (animate: boolean) => {
    const el = thumb.current
    const tab = track.current?.querySelectorAll<HTMLElement>('.tab')[pane.active]
    if (!el) return
    el.hidden = !tab
    if (!tab) return
    el.classList.toggle('instant', !animate)
    el.style.width = tab.offsetWidth + 'px'
    el.style.transform = `translateX(${tab.offsetLeft}px)`
    // When the tabs overflow the bar, keep the open one in view.
    const bar = track.current!
    const l = tab.offsetLeft - 3
    const r = tab.offsetLeft + tab.offsetWidth + 3
    if (l < bar.scrollLeft) bar.scrollTo({ left: l, behavior: animate ? 'smooth' : 'auto' })
    else if (r > bar.scrollLeft + bar.clientWidth) bar.scrollTo({ left: r - bar.clientWidth, behavior: animate ? 'smooth' : 'auto' })
  }
  const activeId = pane.tabs[pane.active]?.id ?? null
  useLayoutEffect(() => {
    const moved = shown.current !== null && activeId !== shown.current
    place(shown.current !== null)
    if (moved && thumb.current && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const el = thumb.current
      el.classList.remove('moving')
      void el.offsetWidth
      el.classList.add('moving')
    }
    shown.current = activeId
  })
  useEffect(() => {
    const ro = new ResizeObserver(() => place(false))
    ro.observe(track.current!)
    return () => ro.disconnect()
  }, [])

  return (
    <div class="tab-bar" onDragOver={allowDrop} onDrop={(e) => drop(e, pane.tabs.length)}>
      {index === 0 && (mobile.value || !leftOpen.value) && (
        <button class="icon-btn glass-btn" title="Show sidebar" onClick={() => (leftOpen.value = true)}>
          <Icon name={mobile.value ? 'menu' : 'panel-left'} />
        </button>
      )}
      <div class={'tabs' + (pane.tabs.length ? '' : ' empty')} ref={track}>
        <span class="tab-thumb" ref={thumb} aria-hidden="true" onAnimationEnd={(e) => e.currentTarget.classList.remove('moving')} />
        {pane.tabs.map((t, ti) => (
          <div
            key={t.id}
            class={'tab' + (ti === pane.active ? ' active' : '')}
            draggable
            onDragStart={(e) => e.dataTransfer!.setData(TAB_TYPE, `${index}:${ti}`)}
            onDragOver={allowDrop}
            onDrop={(e) => drop(e, ti)}
            onMouseDown={(e) => e.button === 0 && activate(index, ti)}
            onAuxClick={(e) => e.button === 1 && closeTab(index, ti)}
            onContextMenu={(e) =>
              openMenu(e, [
                { label: 'Close', icon: 'x', run: () => closeTab(index, ti) },
                { label: 'Close others', run: () => closeOtherTabs(index, ti) },
                ...(!mobile.value ? [{ label: 'Split right', icon: 'split', run: () => (activate(index, ti), splitActive()) }] : []),
              ])
            }
            title={t.path ?? 'Graph'}
          >
            <button
              class="tab-close"
              title="Close"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                closeTab(index, ti)
              }}
            >
              <Icon name="x" size={12} />
            </button>
            <span class="tab-title">{tabTitle(t)}</span>
          </div>
        ))}
      </div>
      <button class="icon-btn glass-btn tab-new" title="Open a note in a new tab" onClick={() => (focusPane(index), openSwitcher(true))}>
        <Icon name="plus" size={16} />
      </button>
      {last && (
        <button class="icon-btn glass-btn" title="Toggle right sidebar" onClick={() => (rightOpen.value = !rightOpen.value)}>
          <Icon name="panel-right" />
        </button>
      )}
    </div>
  )
}

// ── a note: inline title + live editor ───────────────────────────────────────

function NoteTitle({ path }: { path: string }) {
  const ref = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(stem(path))
  useEffect(() => setValue(stem(path)), [path])
  const commit = async () => {
    const name = value.trim()
    if (!name || name === stem(path)) return setValue(stem(path))
    if (BAD_NAME_CHARS.test(name)) {
      toast('Names can’t contain \\ / : * ? " < > | # ^ [ ]', 'error')
      return setValue(stem(path))
    }
    if (!(await renamePath(path, join(dirname(path), name + '.md')))) setValue(stem(path))
  }
  return (
    <input
      ref={ref}
      class="inline-title"
      value={value}
      readOnly={!writable.value}
      spellcheck={false}
      onInput={(e) => setValue(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'ArrowDown') {
          e.preventDefault()
          const view = (e.currentTarget.closest('.note-view') as HTMLElement | null)?.querySelector('.cm-content') as HTMLElement | null
          view?.focus()
        } else if (e.key === 'Escape') {
          setValue(stem(path))
          requestAnimationFrame(() => e.currentTarget?.blur())
        }
      }}
    />
  )
}

function NoteView({ pane, tab }: { pane: Pane; tab: Tab }) {
  const host = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const shown = useRef<string | null>(null)
  const path = tab.path!

  // A layout effect, so the view exists before the one below gives it a note.
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current! })
    viewRef.current = view
    paneViews.set(pane.id, view)
    return () => {
      if (shown.current) tabStates.set(shown.current, { state: view.state, scroll: scroller.current?.scrollTop ?? 0 })
      liveViews.delete(view)
      paneViews.delete(pane.id)
      view.destroy()
    }
  }, [])

  // Show this tab's note, reusing its saved state (undo, cursor, scroll) if any.
  useLayoutEffect(() => {
    const view = viewRef.current!
    const key = `${tab.id}:${path}`
    if (shown.current === key) return
    const scrollTop = scroller.current!.scrollTop
    if (shown.current) tabStates.set(shown.current, { state: view.state, scroll: scrollTop })
    const text = session(path).text
    const saved = tabStates.get(key)
    const prev = shown.current
    const renamed = !saved && prev?.startsWith(tab.id + ':') && !files.has(prev.slice(tab.id.length + 1)) && view.state.doc.toString() === text
    let state: EditorState
    if (renamed) state = view.state.update({ effects: setNotePath.of(path) }).state
    else if (!saved) state = createEditorState(text, path, !writable.value)
    else {
      const cur = saved.state.doc.toString()
      state = saved.state.update({
        changes: cur === text ? undefined : minimalChange(cur, text),
        effects: [readOnly.reconfigure(EditorState.readOnly.of(!writable.value)), setNotePath.of(path)],
        annotations: [remoteEdit.of(true), Transaction.addToHistory.of(false)],
      }).state
    }
    view.setState(state)
    liveViews.set(view, path)
    if (renamed) tabStates.delete(prev!)
    shown.current = key
    scroller.current!.scrollTop = renamed ? scrollTop : (saved?.scroll ?? 0)
  }, [tab.id, path])

  // Cursor jumps requested by search results, backlinks and #heading links.
  useEffect(() => {
    const j = jumps.get(tab.id)
    if (!j) return
    jumps.delete(tab.id)
    const view = viewRef.current!
    requestAnimationFrame(() => {
      if (j.focusTitle) {
        const t = scroller.current?.querySelector('.inline-title') as HTMLInputElement | null
        t?.focus()
        t?.select()
        return
      }
      const line = j.heading != null ? headingLine(view.state.doc.toString(), j.heading) : j.line
      if (line == null) return
      const l = view.state.doc.line(Math.min(line + 1, view.state.doc.lines))
      let anchor = l.from
      let head = l.from
      for (const t of j.query ? parseQuery(j.query) : []) {
        const at = l.text.toLowerCase().indexOf(t)
        if (at >= 0) {
          anchor = l.from + at
          head = anchor + t.length
          break
        }
      }
      view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
      if (!mobile.value) view.focus()
    })
  }, [jumpTick.value, tab.id, path])

  // Read-only while offline, or if the account has been deactivated.
  const canWrite = writable.value
  useEffect(() => {
    viewRef.current?.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(!canWrite)) })
  }, [canWrite])

  // Re-render embeds and link styles when other notes change.
  const rev = vaultRev.value
  useEffect(() => {
    const t = setTimeout(() => viewRef.current?.dispatch({ effects: refreshPreview.of(null) }), 250)
    return () => clearTimeout(t)
  }, [rev])

  const folder = dirname(path)
  return (
    <div class="note-view">
      <ViewHeader tab={tab} path={path}>
        {folder && <span class="crumb-folder">{folder.replace(/\//g, ' / ')} / </span>}
        <span class="crumb-name">{stem(path)}</span>
      </ViewHeader>
      <div
        class="note-scroll"
        ref={scroller}
        onMouseDown={(e) => {
          // Clicking the empty space under the text puts the cursor at the end.
          if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('note-inner')) return
          const view = viewRef.current!
          e.preventDefault()
          view.dispatch({ selection: { anchor: view.state.doc.length } })
          view.focus()
        }}
      >
        <div class="note-inner">
          <NoteTitle path={path} />
          <div ref={host} class="editor-host" />
        </div>
      </div>
    </div>
  )
}

function ViewHeader({ tab, path, children }: { tab: Tab; path?: string; children: ComponentChildren }) {
  const note = path && isNote(path)
  return (
    <div class="view-header">
      <div class="nav-buttons">
        <button class="icon-btn" disabled={!tab.back.length} title="Back (Alt+←)" onClick={() => navigate('back')}>
          <Icon name="left" />
        </button>
        <button class="icon-btn" disabled={!tab.fwd.length} title="Forward (Alt+→)" onClick={() => navigate('fwd')}>
          <Icon name="right" />
        </button>
      </div>
      <div class="crumbs">{children}</div>
      <div class="view-actions">
        {note && (
          <button class="icon-btn" title="Version history" onClick={() => showHistory(path)}>
            <Icon name="history" />
          </button>
        )}
        {!mobile.value && (
          <button class="icon-btn" title="Split right" onClick={splitActive}>
            <Icon name="split" />
          </button>
        )}
        {path && (
          <button
            class="icon-btn"
            title="More"
            onClick={(e) =>
              openMenu(e, [
                { label: 'Open in new tab', icon: 'plus', run: () => openPath(path, { newTab: true }) },
                { label: 'Move to…', icon: 'files', run: () => requireWritable() && pickMoveTarget(path) },
                { label: 'Copy link', icon: 'link', run: () => navigator.clipboard?.writeText(`[[${note ? stem(path) : basename(path)}]]`) },
                ...(note ? [{ label: 'Version history', icon: 'history', run: () => showHistory(path) }] : []),
                'sep',
                { label: 'Delete', icon: 'trash', danger: true, run: () => promptDelete(path) },
              ])
            }
          >
            <Icon name="more" />
          </button>
        )}
      </div>
    </div>
  )
}

/** A vault file's decrypted blob: URL, once it's ready. */
function useFileUrl(path: string, hash?: string) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setUrl(null)
    fileUrl(path)?.then(
      (u) => live && setUrl(u),
      () => live && toast('Couldn’t load that file.', 'error'),
    )
    return () => void (live = false)
  }, [path, hash])
  return url
}

function FileView({ tab }: { tab: Tab }) {
  const path = tab.path!
  const f = files.get(path)
  const url = useFileUrl(path, f?.hash) ?? undefined
  const ext = extOf(path)
  let body
  if (!f) body = <div class="empty-hint">This file no longer exists.</div>
  else if (!url) body = <div class="empty-hint">Decrypting…</div>
  else if (isImage(path)) body = <img src={url} alt={basename(path)} />
  else if (/\.(mp3|wav|ogg|m4a|flac)$/.test(ext)) body = <audio controls src={url} />
  else if (/\.(mp4|webm|mov)$/.test(ext)) body = <video controls src={url} />
  else if (ext === '.pdf') body = <iframe src={url} title={basename(path)} />
  else
    body = (
      <div class="empty-hint">
        No preview for this kind of file.{' '}
        <a href={url} download={basename(path)}>
          Download it
        </a>
      </div>
    )
  return (
    <div class="file-view">
      <ViewHeader tab={tab} path={path}>
        <span class="crumb-name">{basename(path)}</span>
      </ViewHeader>
      <div class="file-body">{body}</div>
    </div>
  )
}

function Empty() {
  return (
    <div class="empty-pane">
      <div class="empty-actions">
        <button class="link-btn" onClick={() => createNote()}>
          Create new note <kbd>Alt+N</kbd>
        </button>
        <button class="link-btn" onClick={() => openSwitcher()}>
          Go to file <kbd>Ctrl+O</kbd>
        </button>
        <button class="link-btn" onClick={() => openDaily()}>
          Today’s daily note <kbd>Alt+D</kbd>
        </button>
      </div>
    </div>
  )
}

export function Panes() {
  const l = layout.value
  // Forget editor states of tabs that are gone.
  useEffect(() => {
    const ids = new Set(l.panes.flatMap((p) => p.tabs.map((t) => t.id)))
    for (const key of tabStates.keys()) if (!ids.has(key.slice(0, key.indexOf(':')))) tabStates.delete(key)
  }, [l])
  const panes = mobile.value ? [l.panes[l.active] ?? l.panes[0]] : l.panes
  return (
    <div class="panes">
      {panes.map((pane) => {
        const index = l.panes.indexOf(pane)
        const tab = pane.tabs[pane.active]
        return (
          <section key={pane.id} class={'pane' + (index === l.active && l.panes.length > 1 ? ' focused' : '')} onMouseDownCapture={() => focusPane(index)}>
            <TabBar pane={pane} index={index} last={index === l.panes.length - 1 || mobile.value} />
            <div class="pane-body">
              {!tab ? <Empty /> : tab.kind === 'graph' ? <Graph /> : tab.kind === 'note' ? <NoteView pane={pane} tab={tab} /> : <FileView tab={tab} />}
            </div>
          </section>
        )
      })}
    </div>
  )
}
