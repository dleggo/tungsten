// Panes, their toolbars, and what a pane shows: a note (live editor), the
// graph, or another file (image, PDF, audio...).
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { createNote, openDaily, renamePath, requireWritable } from '../actions'
import { createEditorState, readOnly, refreshPreview, remoteEdit, setNotePath } from '../editor/setup'
import { closePane, focusPane, jumps, jumpTick, layout, navigate, splitActive, type Pane, type Place } from '../layout'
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

/** Editor state (undo history, cursor, scroll) of each note in a pane's history, keyed "pane:path", so going back restores it. */
const noteStates = new Map<string, { state: EditorState; scroll: number }>()
/** The editor in each pane, for commands that act on "the current editor". */
export const paneViews = new Map<string, EditorView>()

export function activeView(): EditorView | null {
  const l = layout.value
  const pane = l.panes[l.active]
  return (pane && paneViews.get(pane.id)) ?? null
}

const placeTitle = (p: Place) => (p.kind === 'graph' ? 'Graph' : isNote(p.path!) ? stem(p.path!) : basename(p.path!))

// ── the toolbar ──────────────────────────────────────────────────────────────

/** Across the top of a pane, in glass over what it shows: the sidebar buttons, back and
 *  forward, where you are, and what you can do there. */
function Toolbar({ pane, index, last }: { pane: Pane; index: number; last: boolean }) {
  const place = pane.place
  const path = place?.path
  const note = !!path && isNote(path)
  const folder = path ? dirname(path) : ''
  const split = layout.value.panes.length > 1 && !mobile.value
  return (
    <div class="toolbar">
      {/* Each sidebar's toggle stands just outside it, in the pane beside it, so it's there
          whether the sidebar is shown or hidden. On a phone the left one opens the drawer. */}
      {index === 0 && (
        <button
          class="icon-btn glass-btn"
          title={mobile.value ? 'Show sidebar' : 'Toggle left sidebar'}
          onClick={() => (leftOpen.value = mobile.value || !leftOpen.value)}
        >
          <Icon name={mobile.value ? 'menu' : 'panel-left'} />
        </button>
      )}
      {place && (
        <div class="nav-buttons">
          <button class="icon-btn" disabled={!pane.back.length} title="Back (Alt+←)" onClick={() => navigate('back')}>
            <Icon name="left" />
          </button>
          <button class="icon-btn" disabled={!pane.fwd.length} title="Forward (Alt+→)" onClick={() => navigate('fwd')}>
            <Icon name="right" />
          </button>
        </div>
      )}
      <div class="crumbs">
        {place && (
          <>
            {folder && <span class="crumb-folder">{folder.replace(/\//g, ' / ')} / </span>}
            <span class="crumb-name">{placeTitle(place)}</span>
          </>
        )}
      </div>
      {place && (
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
          {split && (
            <button class="icon-btn" title="Close this pane (Alt+W)" onClick={() => closePane(index)}>
              <Icon name="x" />
            </button>
          )}
        </div>
      )}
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

function NoteView({ pane }: { pane: Pane }) {
  const host = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const shown = useRef<string | null>(null)
  const path = pane.place!.path!

  // A layout effect, so the view exists before the one below gives it a note.
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current! })
    viewRef.current = view
    paneViews.set(pane.id, view)
    return () => {
      if (shown.current) noteStates.set(shown.current, { state: view.state, scroll: scroller.current?.scrollTop ?? 0 })
      liveViews.delete(view)
      paneViews.delete(pane.id)
      view.destroy()
    }
  }, [])

  // Show the pane's note, reusing its saved state (undo, cursor, scroll) if any.
  useLayoutEffect(() => {
    const view = viewRef.current!
    const key = `${pane.id}:${path}`
    if (shown.current === key) return
    const scrollTop = scroller.current!.scrollTop
    if (shown.current) noteStates.set(shown.current, { state: view.state, scroll: scrollTop })
    const text = session(path).text
    const saved = noteStates.get(key)
    const prev = shown.current
    const renamed = !saved && prev?.startsWith(pane.id + ':') && !files.has(prev.slice(pane.id.length + 1)) && view.state.doc.toString() === text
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
    if (renamed) noteStates.delete(prev!)
    shown.current = key
    scroller.current!.scrollTop = renamed ? scrollTop : (saved?.scroll ?? 0)
  }, [pane.id, path])

  // Cursor jumps requested by search results, backlinks and #heading links.
  useEffect(() => {
    const j = jumps.get(pane.id)
    if (!j) return
    jumps.delete(pane.id)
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
  }, [jumpTick.value, pane.id, path])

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

  return (
    <div class="note-view">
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

function FileView({ pane }: { pane: Pane }) {
  const path = pane.place!.path!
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
  // Forget editor states of notes no longer in any pane's history.
  useEffect(() => {
    const keep = new Set(l.panes.flatMap((p) => [p.place, ...p.back, ...p.fwd].map((x) => x?.path && `${p.id}:${x.path}`)))
    for (const key of noteStates.keys()) if (!keep.has(key)) noteStates.delete(key)
  }, [l])
  const panes = mobile.value ? [l.panes[l.active] ?? l.panes[0]] : l.panes
  return (
    <div class="panes">
      {panes.map((pane) => {
        const index = l.panes.indexOf(pane)
        const place = pane.place
        return (
          <section key={pane.id} class={'pane' + (index === l.active && l.panes.length > 1 ? ' focused' : '')} onMouseDownCapture={() => focusPane(index)}>
            <Toolbar pane={pane} index={index} last={index === l.panes.length - 1 || mobile.value} />
            <div class="pane-body">
              {!place ? <Empty /> : place.kind === 'graph' ? <Graph /> : place.kind === 'note' ? <NoteView pane={pane} /> : <FileView pane={pane} />}
            </div>
          </section>
        )
      })}
    </div>
  )
}
