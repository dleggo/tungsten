// Account dialogs: change password, recently deleted, import a folder, and
// export everything as plain files.
import { useEffect, useMemo, useState } from 'preact/hooks'
import { loadVault, requireWritable } from '../actions'
import { displayName } from '../markdown'
import { noteText } from '../notes'
import { changePassword, MIN_PASSWORD } from '../session'
import { bump, closeModal, errorToast, files, me, modal, toast } from '../store'
import { dirname, formatDate, timeAgo } from '../util'
import * as vault from '../vault'
import { zip, type ZipEntry } from '../zip'
import { Modal } from './Modal'

// ── change password ──────────────────────────────────────────────────────────

export function showChangePassword() {
  modal.value = <ChangePassword />
}

function ChangePassword() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problem = next && next.length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters.` : confirm && confirm !== next ? 'The new passwords don’t match.' : ''
  const submit = async (e: Event) => {
    e.preventDefault()
    if (problem || next !== confirm) return setError(problem || 'The new passwords don’t match.')
    setBusy(true)
    setError('')
    try {
      await changePassword(current, next)
      closeModal()
      toast('Password changed. Your other devices were signed out.')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal class="dialog">
      <form onSubmit={submit}>
        <h3>Change password</h3>
        <input type="text" autoComplete="username" value={me.value?.username} readOnly hidden />
        <input class="text-input" type="password" placeholder="Current password" autoComplete="current-password" autofocus value={current} onInput={(e) => setCurrent(e.currentTarget.value)} />
        <input class="text-input" type="password" placeholder="New password" autoComplete="new-password" value={next} onInput={(e) => setNext(e.currentTarget.value)} />
        <input class="text-input" type="password" placeholder="Confirm new password" autoComplete="new-password" value={confirm} onInput={(e) => setConfirm(e.currentTarget.value)} />
        <p class="dialog-message">Your notes stay as they are and your recovery key keeps working. Other devices will need the new password.</p>
        {(error || problem) && <div class="login-error">{error || problem}</div>}
        <div class="dialog-buttons">
          <button type="button" class="btn" onClick={closeModal}>
            Cancel
          </button>
          <button type="submit" class="btn btn-accent" disabled={busy || !current || !next || !confirm}>
            {busy ? 'Changing…' : 'Change password'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

// ── recently deleted ─────────────────────────────────────────────────────────

export function showTrash() {
  modal.value = <Trash key={Date.now()} />
}

function Trash() {
  const [list, setList] = useState<vault.TrashEntry[] | null>(null)
  useEffect(() => {
    vault.trash().then(setList, (e) => {
      setList([])
      errorToast(e)
    })
  }, [])
  const restore = async (t: vault.TrashEntry) => {
    if (!requireWritable()) return
    try {
      const f = await vault.restore(t)
      files.set(f.path, f)
      bump()
      setList((l) => l && l.filter((x) => x !== t))
      toast(f.path === t.item.path ? `Restored "${displayName(f.path)}"` : `Restored as "${displayName(f.path)}"`)
    } catch (e) {
      errorToast(e)
    }
  }
  return (
    <Modal class="trash">
      <div class="history-head">
        <h3>Recently deleted</h3>
        <button class="icon-btn" onClick={closeModal} title="Close">
          ✕
        </button>
      </div>
      <div class="settings-body">
        {list === null && <div class="empty-hint">Loading…</div>}
        {list?.length === 0 && <div class="empty-hint">Nothing has been deleted.</div>}
        {list?.map((t) => (
          <div class="person" key={t.id}>
            <div>
              <div class="setting-label">{displayName(t.item.path)}</div>
              <div class="setting-help">
                {dirname(t.item.path) ? dirname(t.item.path) + ' · ' : ''}deleted {timeAgo(t.time)}
              </div>
            </div>
            <div class="person-actions">
              <button class="btn" onClick={() => restore(t)}>
                Restore
              </button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  )
}

// ── import ───────────────────────────────────────────────────────────────────

export function importFolder() {
  if (!requireWritable()) return
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = true
  input.webkitdirectory = true
  input.onchange = () => {
    const list = [...(input.files ?? [])]
    if (list.length) modal.value = <Importing files={list} />
  }
  input.click()
}

function Importing({ files: picked }: { files: File[] }) {
  // Paths relative to the chosen folder, leaving out hidden folders like .obsidian, .trash and .git.
  const entries = useMemo(
    () =>
      picked
        .map((file) => {
          const parts = (file.webkitRelativePath || file.name).split('/')
          if (parts.length > 1) parts.shift()
          return { path: parts.join('/'), file }
        })
        .filter((e) => e.path && !e.path.split('/').some((s) => s.startsWith('.'))),
    [],
  )
  const [done, setDone] = useState(0)
  const [result, setResult] = useState<{ imported: number; skipped: number } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    vault.importFiles(entries, setDone).then(
      async (r) => {
        await loadVault()
        setResult(r)
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    )
  }, [])
  const finished = !!result || !!error
  return (
    <Modal class="dialog" onClose={finished ? closeModal : () => {}}>
      <h3>{finished ? (error ? 'Import stopped' : 'Import finished') : 'Importing…'}</h3>
      {!finished && (
        <>
          <p class="dialog-message">
            Encrypting and uploading {done.toLocaleString()} of {entries.length.toLocaleString()} files. Keep this tab open.
          </p>
          <progress class="import-progress" max={entries.length} value={done} />
        </>
      )}
      {result && (
        <p class="dialog-message">
          Imported {result.imported.toLocaleString()} file{result.imported === 1 ? '' : 's'}.
          {result.skipped > 0 && ` Skipped ${result.skipped.toLocaleString()} that already existed (nothing was overwritten).`}
        </p>
      )}
      {error && (
        <p class="dialog-message">
          {error} {done > 0 && 'What was imported before this is kept; importing the same folder again skips it.'}
        </p>
      )}
      {finished && (
        <div class="dialog-buttons">
          <button class="btn btn-accent" onClick={closeModal}>
            Done
          </button>
        </div>
      )}
    </Modal>
  )
}

// ── export ───────────────────────────────────────────────────────────────────

let exporting = false

/** Every note and attachment, decrypted, as a zip of plain files. Works offline and when deactivated. */
export async function exportVault() {
  if (exporting) return
  exporting = true
  try {
    const items = vault.allItems()
    toast(`Exporting ${items.length.toLocaleString()} files…`)
    const enc = new TextEncoder()
    const entries: ZipEntry[] = []
    for (const it of items) {
      if (it.kind === 'folder') entries.push({ path: it.path })
      else if (it.kind === 'note') entries.push({ path: it.path, data: enc.encode(noteText(it.path) || it.content), mtime: it.mtime })
      else entries.push({ path: it.path, data: await vault.readFile(it.path), mtime: it.mtime })
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(zip(entries))
    a.download = `tungsten-${me.value?.username ?? 'notes'}-${formatDate(new Date(), 'YYYY-MM-DD')}.zip`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  } catch (e) {
    errorToast(e)
  } finally {
    exporting = false
  }
}
