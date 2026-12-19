import { useState } from 'preact/hooks'
import { logout, requireWritable } from '../actions'
import { closeModal, errorToast, me, modal, noteFont, settings, theme, toast, type Settings as S } from '../store'
import { formatDate } from '../util'
import { commands, showKeys } from '../commands'
import * as vault from '../vault'
import { exportVault, importFolder, showChangePassword, showTrash } from './Account'
import { Modal } from './Modal'
import { Segmented } from './Segmented'
import { showPeople } from './People'

export function showSettings() {
  modal.value = <SettingsDialog />
}

const fields: { key: keyof S; label: string; help: string; placeholder?: string }[] = [
  { key: 'newNoteFolder', label: 'New notes go in', help: 'Folder for new notes. Leave empty for the vault root.', placeholder: '(vault root)' },
  { key: 'attachmentsFolder', label: 'Attachments folder', help: 'Where pasted and dropped images are saved.' },
  { key: 'dailyFolder', label: 'Daily notes folder', help: 'Where today’s note is created.' },
  { key: 'dailyFormat', label: 'Daily note name', help: 'Date format: YYYY MM DD, dddd (weekday), MMMM (month). Slashes make folders.' },
  { key: 'dailyTemplate', label: 'Daily note template', help: 'A note whose text starts each daily note. Optional.' },
  { key: 'templatesFolder', label: 'Templates folder', help: 'Notes here are offered by "Insert template" (Alt+T). Use {{title}}, {{date}}, {{time}}.' },
]

function SettingsDialog() {
  const [draft, setDraft] = useState({ ...settings.value })
  const [saving, setSaving] = useState(false)
  const save = async (e: Event) => {
    e.preventDefault()
    if (!requireWritable()) return
    setSaving(true)
    try {
      settings.value = await vault.saveSettings(draft)
      toast('Settings saved')
      closeModal()
    } catch (err) {
      errorToast(err)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal class="settings">
      <form onSubmit={save}>
        <div class="history-head">
          <h3>Settings</h3>
          <button type="button" class="icon-btn" onClick={closeModal} title="Close">
            ✕
          </button>
        </div>
        <div class="settings-body">
          <section>
            <h4>Account</h4>
            <div class="setting">
              <div>
                <div class="setting-label">
                  {me.value?.username}
                  {me.value?.admin && <span class="badge accent">admin</span>}
                  {me.value?.active === false && <span class="badge danger">deactivated</span>}
                </div>
                <div class="setting-help">
                  {me.value?.active === false
                    ? 'An admin deactivated this account: your notes are all here and you can read and export them, but not change them.'
                    : 'Your notes are encrypted on your devices. The server only ever stores ciphertext.'}
                </div>
              </div>
              <button type="button" class="btn" onClick={showChangePassword}>
                Change password
              </button>
            </div>
            <div class="setting">
              <div>
                <div class="setting-label">Export</div>
                <div class="setting-help">Download every note and attachment as a zip of plain files, readable by Obsidian or any editor.</div>
              </div>
              <button type="button" class="btn" onClick={exportVault}>
                Export .zip
              </button>
            </div>
            <div class="setting">
              <div>
                <div class="setting-label">Import a folder</div>
                <div class="setting-help">Add an existing vault (from Obsidian, or Tungsten’s old data/vault). Nothing is overwritten: names that are taken are skipped.</div>
              </div>
              <button type="button" class="btn" onClick={importFolder}>
                Choose folder…
              </button>
            </div>
            <div class="setting">
              <div>
                <div class="setting-label">Recently deleted</div>
                <div class="setting-help">Deleted notes and files, ready to restore.</div>
              </div>
              <button type="button" class="btn" onClick={showTrash}>
                Show
              </button>
            </div>
            {me.value?.admin && me.value.active && (
              <div class="setting">
                <div>
                  <div class="setting-label">People</div>
                  <div class="setting-help">Invite people, make admins, and deactivate accounts.</div>
                </div>
                <button type="button" class="btn" onClick={showPeople}>
                  Manage
                </button>
              </div>
            )}
          </section>
          <section>
            <h4>Appearance</h4>
            <div class="setting">
              <div>
                <div class="setting-label">Theme</div>
                <div class="setting-help">Stored on this device.</div>
              </div>
              <Segmented
                label="Theme"
                options={[
                  { value: 'dark', label: 'Dark' },
                  { value: 'light', label: 'Light' },
                ]}
                value={theme.value}
                onChange={(v) => (theme.value = v)}
              />
            </div>
            <div class="setting">
              <div>
                <div class="setting-label">Note font</div>
                <div class="setting-help">The typeface notes are written in. Stored on this device.</div>
              </div>
              <Segmented
                label="Note font"
                options={[
                  { value: 'sans', label: 'Sans serif' },
                  { value: 'serif', label: 'Serif' },
                ]}
                value={noteFont.value}
                onChange={(v) => (noteFont.value = v)}
              />
            </div>
          </section>
          <section>
            <h4>Files</h4>
            {fields.map((f) => (
              <label class="setting" key={f.key}>
                <div>
                  <div class="setting-label">{f.label}</div>
                  <div class="setting-help">
                    {f.help}
                    {f.key === 'dailyFormat' && draft.dailyFormat && <> Today: <b>{formatDate(new Date(), draft.dailyFormat)}</b></>}
                  </div>
                </div>
                <input class="text-input" value={draft[f.key]} placeholder={f.placeholder} spellcheck={false} onInput={(e) => setDraft({ ...draft, [f.key]: e.currentTarget.value })} />
              </label>
            ))}
          </section>
          <section>
            <h4>Hotkeys</h4>
            <div class="hotkeys">
              {commands
                .filter((c) => c.keys)
                .map((c) => (
                  <div class="hotkey">
                    <span>{c.name}</span>
                    <kbd>{showKeys(c.keys!)}</kbd>
                  </div>
                ))}
              {[
                ['Bold / italic / highlight', 'Mod+B · Mod+I · Mod+Shift+H'],
                ['Toggle checkbox', 'Mod+Enter'],
                ['Find in note', 'Mod+F'],
                ['Open link to the right', 'Mod+Click'],
              ].map(([name, keys]) => (
                <div class="hotkey">
                  <span>{name}</span>
                  <kbd>{showKeys(keys)}</kbd>
                </div>
              ))}
            </div>
          </section>
        </div>
        <div class="dialog-buttons spread">
          <button type="button" class="btn" onClick={logout}>
            Sign out
          </button>
          <span>
            <button type="button" class="btn" onClick={closeModal}>
              Cancel
            </button>
            <button type="submit" class="btn btn-accent" disabled={saving}>
              Save
            </button>
          </span>
        </div>
      </form>
    </Modal>
  )
}
