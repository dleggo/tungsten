// Modal shell, prompt/confirm dialogs, and the fuzzy picker that powers the
// command palette, quick switcher, template and folder pickers.
import type { ComponentChildren } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { closeModal, modal } from '../store'
import { fuzzy } from '../util'

export function Modal({ children, class: cls = '', onClose = closeModal }: { children: ComponentChildren; class?: string; onClose?: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    addEventListener('keydown', key, true)
    return () => removeEventListener('keydown', key, true)
  }, [onClose])
  return (
    <div class="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class={'modal ' + cls} role="dialog" aria-modal="true">
        {children}
      </div>
    </div>
  )
}

/** Ask for a line of text. Resolves to null if cancelled. */
export function prompt(opts: { title: string; value?: string; placeholder?: string; ok?: string; selectStem?: boolean }) {
  return new Promise<string | null>((resolve) => {
    const done = (v: string | null) => {
      closeModal()
      resolve(v)
    }
    modal.value = <PromptDialog {...opts} done={done} />
  })
}

function PromptDialog({ title, value = '', placeholder, ok = 'OK', selectStem, done }: Parameters<typeof prompt>[0] & { done: (v: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = input.current!
    el.focus()
    // Select the name but not the extension, like a file manager.
    if (selectStem && value.lastIndexOf('.') > 0) el.setSelectionRange(0, value.lastIndexOf('.'))
    else el.select()
  }, [])
  return (
    <Modal class="dialog" onClose={() => done(null)}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const v = input.current!.value.trim()
          done(v || null)
        }}
      >
        <h3>{title}</h3>
        <input ref={input} class="text-input" defaultValue={value} placeholder={placeholder} spellcheck={false} />
        <div class="dialog-buttons">
          <button type="button" class="btn" onClick={() => done(null)}>
            Cancel
          </button>
          <button type="submit" class="btn btn-accent">
            {ok}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function confirm(opts: { title: string; message?: ComponentChildren; ok?: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) => {
    const done = (v: boolean) => {
      closeModal()
      resolve(v)
    }
    modal.value = (
      <Modal class="dialog" onClose={() => done(false)}>
        <h3>{opts.title}</h3>
        {opts.message && <p class="dialog-message">{opts.message}</p>}
        <div class="dialog-buttons">
          <button class="btn" onClick={() => done(false)}>
            Cancel
          </button>
          <button class={'btn ' + (opts.danger ? 'btn-danger' : 'btn-accent')} onClick={() => done(true)} ref={(el) => el?.focus()}>
            {opts.ok ?? 'OK'}
          </button>
        </div>
      </Modal>
    )
  })
}

// ── the picker ───────────────────────────────────────────────────────────────

export type PickItem = { key: string; label: string; detail?: string; hint?: string; icon?: ComponentChildren }

export function Highlighted({ text, indices }: { text: string; indices: number[] }) {
  if (!indices.length) return <>{text}</>
  const set = new Set(indices)
  const out: ComponentChildren[] = []
  let run = ''
  let marked = false
  for (let i = 0; i <= text.length; i++) {
    const m = set.has(i)
    if (i === text.length || m !== marked) {
      if (run) out.push(marked ? <mark>{run}</mark> : run)
      run = ''
      marked = m
    }
    if (i < text.length) run += text[i]
  }
  return <>{out}</>
}

type PickerProps = {
  placeholder: string
  items: PickItem[]
  onPick: (item: PickItem, e: { newTab: boolean }) => void
  /** Offered when nothing matches, e.g. "Create note". */
  onCreate?: (query: string, e: { newTab: boolean }) => void
  createLabel?: (query: string) => string
  footer?: ComponentChildren
  /** Order shown for an empty query; defaults to the items' order. */
  limit?: number
}

export function Picker({ placeholder, items, onPick, onCreate, createLabel, footer, limit = 60 }: PickerProps) {
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const results = useMemo(() => {
    if (!query.trim()) return items.slice(0, limit).map((item) => ({ item, indices: [] as number[] }))
    const out: { item: PickItem; indices: number[]; score: number }[] = []
    for (const item of items) {
      const m = fuzzy(query, item.label)
      if (m) out.push({ item, indices: m.indices, score: m.score })
      else if (item.detail) {
        const d = fuzzy(query, item.detail + '/' + item.label)
        if (d) out.push({ item, indices: [], score: d.score - 500 })
      }
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit)
  }, [query, items])
  const canCreate = !!onCreate && !!query.trim() && !results.some((r) => r.item.label.toLowerCase() === query.trim().toLowerCase())
  const count = results.length + (canCreate ? 1 : 0)

  useEffect(() => setSel(0), [query])
  useEffect(() => list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest' }), [sel])

  const choose = (i: number, newTab: boolean) => {
    if (i < results.length) onPick(results[i].item, { newTab })
    else if (canCreate) onCreate!(query.trim(), { newTab })
  }

  return (
    <Modal class="picker">
      <input
        class="picker-input"
        placeholder={placeholder}
        value={query}
        autofocus
        ref={(el) => el?.focus()}
        spellcheck={false}
        onInput={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) setSel((s) => (s + 1) % Math.max(count, 1))
          else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) setSel((s) => (s - 1 + count) % Math.max(count, 1))
          else if (e.key === 'Enter') choose(sel, e.ctrlKey || e.metaKey)
          else return
          e.preventDefault()
        }}
      />
      <div class="picker-list" ref={list}>
        {results.map((r, i) => (
          <div
            key={r.item.key}
            class={'picker-item' + (i === sel ? ' selected' : '')}
            onMouseMove={() => i !== sel && setSel(i)}
            onClick={(e) => choose(i, e.ctrlKey || e.metaKey)}
          >
            {r.item.icon}
            <span class="picker-label">
              <Highlighted text={r.item.label} indices={r.indices} />
              {r.item.detail && <span class="picker-detail">{r.item.detail}</span>}
            </span>
            {r.item.hint && <kbd>{r.item.hint}</kbd>}
          </div>
        ))}
        {canCreate && (
          <div class={'picker-item picker-create' + (sel === results.length ? ' selected' : '')} onMouseMove={() => setSel(results.length)} onClick={(e) => choose(results.length, e.ctrlKey || e.metaKey)}>
            <span class="picker-label">{createLabel ? createLabel(query.trim()) : `Create "${query.trim()}"`}</span>
            <kbd>Enter</kbd>
          </div>
        )}
        {!count && <div class="picker-empty">No matches</div>}
      </div>
      {footer && <div class="picker-footer">{footer}</div>}
    </Modal>
  )
}
