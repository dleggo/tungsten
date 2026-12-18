// Version history for one note: the server's snapshots, a diff against the
// current text, and restore (which itself snapshots the current text first).
import { useEffect, useMemo, useState } from 'preact/hooks'
import { requireWritable } from '../actions'
import { noteText, writeText } from '../notes'
import { closeModal, errorToast, modal, online, toast } from '../store'
import { diffLines, stem, timeAgo } from '../util'
import { Modal } from './Modal'
import * as vault from '../vault'

export function showHistory(path: string) {
  modal.value = <History path={path} />
}

type Version = { id: string; time: number; size: number }

function History({ path }: { path: string }) {
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [showDiff, setShowDiff] = useState(true)

  useEffect(() => {
    vault.history(path).then(
      (v) => {
        setVersions(v)
        if (v[0]) setSel(v[0].id)
      },
      (e) => {
        setVersions([])
        if (online.value) errorToast(e)
      },
    )
  }, [path])

  useEffect(() => {
    if (!sel) return
    setText(null)
    vault.historyVersion(path, sel).then((r) => setText(r.content), errorToast)
  }, [sel])

  const current = noteText(path)
  const diff = useMemo(() => (text != null && showDiff ? diffLines(text, current) : null), [text, current, showDiff])

  const restore = async () => {
    if (text == null || !requireWritable()) return
    await writeText(path, text, true)
    closeModal()
    toast('Restored. The version you replaced is in history too.')
  }

  return (
    <Modal class="history">
      <div class="history-head">
        <h3>History · {stem(path)}</h3>
        <button class="icon-btn" onClick={closeModal} title="Close">
          ✕
        </button>
      </div>
      <div class="history-body">
        <div class="history-list">
          {versions === null && <div class="empty-hint">Loading…</div>}
          {versions?.length === 0 && <div class="empty-hint">No earlier versions yet. Snapshots are taken as you edit, at most every five minutes.</div>}
          {versions?.map((v) => (
            <button key={v.id} class={'history-item' + (v.id === sel ? ' selected' : '')} onClick={() => setSel(v.id)}>
              <span>{new Date(v.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
              <span class="muted">
                {timeAgo(v.time)} · {v.size < 1024 ? `${v.size} B` : `${(v.size / 1024).toFixed(1)} KB`}
              </span>
            </button>
          ))}
        </div>
        <div class="history-preview">
          {sel && (
            <div class="history-toolbar">
              <label class="toggle">
                <input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.currentTarget.checked)} /> Show changes since this version
              </label>
              <button class="btn btn-accent" disabled={text == null} onClick={restore}>
                Restore this version
              </button>
            </div>
          )}
          <pre class="history-text">
            {text == null
              ? sel && 'Loading…'
              : diff
                ? diff.map((l, i) => (
                    <div key={i} class={'diff-' + l.kind}>
                      {l.kind === 'add' ? '+ ' : l.kind === 'del' ? '− ' : '  '}
                      {l.text || ' '}
                    </div>
                  ))
                : text}
          </pre>
        </div>
      </div>
    </Modal>
  )
}
