// Sidebar panels: full-text search and backlinks.
import { useComputed, useSignal } from '@preact/signals'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { openPath, activeNote } from '../layout'
import { linkIndex } from '../links'
import { noteText } from '../notes'
import { search, snippet, type SearchHit } from '../search'
import { files, leftOpen, mobile, searchFocus, searchQuery, vaultRev } from '../store'
import { debounce, dirname, isNote, stem } from '../util'
import { Icon } from './Icon'

function Snippet({ hit }: { hit: SearchHit }) {
  const s = snippet(hit)
  const parts = []
  let at = 0
  for (const [a, b] of s.ranges) {
    if (a < at) continue
    parts.push(s.text.slice(at, a), <mark>{s.text.slice(a, b)}</mark>)
    at = b
  }
  parts.push(s.text.slice(at))
  return <>{parts}</>
}

export const focusSearch = () => void searchFocus.value++

export function SearchPanel() {
  const [q, setQ] = useState(searchQuery.value)
  const [debounced, setDebounced] = useState(q)
  const update = useMemo(() => debounce(setDebounced, 150), [])
  const collapsed = useSignal(new Set<string>())
  const input = useRef<HTMLInputElement>(null)
  const focusTick = searchFocus.value
  useLayoutEffect(() => {
    if (focusTick) input.current?.select()
  }, [focusTick])
  // Someone else (a #tag click) can set the query.
  useEffect(() => searchQuery.subscribe((v) => (setQ(v), setDebounced(v))), [])
  const list = useMemo(() => search(debounced), [debounced, vaultRev.value])

  const open = (path: string, line: number | undefined, e: MouseEvent) => {
    openPath(path, { newTab: e.ctrlKey || e.metaKey, jump: line != null ? { line, query: debounced } : undefined })
    if (mobile.value) leftOpen.value = false
  }

  return (
    <div class="panel search-panel">
      <div class="search-box">
        <Icon name="search" size={15} />
        <input
          ref={input}
          class="search-input"
          placeholder="Search notes…"
          value={q}
          spellcheck={false}
          onInput={(e) => {
            setQ(e.currentTarget.value)
            update(e.currentTarget.value)
          }}
          onKeyDown={(e) => e.key === 'Escape' && (setQ(''), setDebounced(''))}
        />
        {q && (
          <button class="icon-btn" title="Clear" onClick={() => (setQ(''), setDebounced(''))}>
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
      {debounced.trim() && (
        <div class="panel-meta">
          {list.length} {list.length === 1 ? 'note' : 'notes'}
          {list.length >= 200 ? '+' : ''}
        </div>
      )}
      <div class="panel-scroll">
        {list.map((r) => {
          const shut = collapsed.value.has(r.path)
          return (
            <div class="result" key={r.path}>
              <div class="result-title" onClick={(e) => open(r.path, r.hits[0]?.line, e)}>
                <button
                  class="icon-btn caret"
                  onClick={(e) => {
                    e.stopPropagation()
                    const s = new Set(collapsed.value)
                    shut ? s.delete(r.path) : s.add(r.path)
                    collapsed.value = s
                  }}
                >
                  <Icon name={shut ? 'chevron' : 'chevron-down'} size={13} />
                </button>
                <span class="result-name">{stem(r.path)}</span>
                {dirname(r.path) && <span class="result-folder">{dirname(r.path)}</span>}
                <span class="result-count">{r.total || ''}</span>
              </div>
              {!shut &&
                r.hits.map((h) => (
                  <div class="result-line" key={h.line} onClick={(e) => open(r.path, h.line, e)}>
                    <Snippet hit={h} />
                  </div>
                ))}
            </div>
          )
        })}
        {!debounced.trim() && <div class="empty-hint">Words must all appear. Use "quotes" for a phrase. Click a #tag in a note to find it.</div>}
      </div>
    </div>
  )
}

export function BacklinksPanel() {
  const path = activeNote.value
  const showUnlinked = useSignal(false)
  const incoming = path ? (linkIndex.value.incoming.get(path) ?? []) : []
  const groups = new Map<string, number[]>()
  for (const b of incoming) {
    const lines = groups.get(b.source) ?? []
    if (!lines.includes(b.link.line)) lines.push(b.link.line)
    groups.set(b.source, lines)
  }
  const unlinked = useComputed(() => {
    vaultRev.value
    const p = activeNote.value
    if (!p || !showUnlinked.value) return []
    const name = stem(p).toLowerCase()
    if (name.length < 3) return []
    const linked = new Set((linkIndex.value.incoming.get(p) ?? []).map((b) => b.source))
    const out: { source: string; line: number; text: string }[] = []
    for (const f of files.values()) {
      if (!isNote(f.path) || f.path === p || linked.has(f.path) || !f.content?.toLowerCase().includes(name)) continue
      const lines = f.content.split('\n')
      const i = lines.findIndex((l) => l.toLowerCase().includes(name))
      out.push({ source: f.path, line: i, text: lines[i] })
    }
    return out.slice(0, 50)
  })

  if (!path) return <div class="panel"><div class="empty-hint">Open a note to see what links to it.</div></div>

  const open = (source: string, line: number, e: MouseEvent) => openPath(source, { newTab: e.ctrlKey || e.metaKey, jump: { line, query: stem(path) } })

  return (
    <div class="panel">
      <div class="panel-scroll">
        <div class="panel-section-title">
          Linked mentions <span class="badge">{groups.size}</span>
        </div>
        {!groups.size && <div class="empty-hint">No notes link here yet.</div>}
        {[...groups].map(([source, lines]) => {
          const text = noteText(source).split('\n')
          return (
            <div class="result" key={source}>
              <div class="result-title" onClick={(e) => open(source, lines[0], e)}>
                <Icon name="file" size={14} />
                <span class="result-name">{stem(source)}</span>
                {dirname(source) && <span class="result-folder">{dirname(source)}</span>}
              </div>
              {lines.slice(0, 4).map((l) => (
                <div class="result-line" key={l} onClick={(e) => open(source, l, e)}>
                  {(text[l] ?? '').trim().slice(0, 200)}
                </div>
              ))}
            </div>
          )
        })}
        <button class="panel-section-title clickable" onClick={() => (showUnlinked.value = !showUnlinked.value)}>
          <Icon name={showUnlinked.value ? 'chevron-down' : 'chevron'} size={13} /> Unlinked mentions
          {showUnlinked.value && <span class="badge">{unlinked.value.length}</span>}
        </button>
        {showUnlinked.value &&
          unlinked.value.map((u) => (
            <div class="result" key={u.source}>
              <div class="result-title" onClick={(e) => open(u.source, u.line, e)}>
                <Icon name="file" size={14} />
                <span class="result-name">{stem(u.source)}</span>
              </div>
              <div class="result-line" onClick={(e) => open(u.source, u.line, e)}>
                {u.text.trim().slice(0, 200)}
              </div>
            </div>
          ))}
      </div>
    </div>
  )
}
