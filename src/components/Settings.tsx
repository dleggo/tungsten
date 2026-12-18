import { useState } from 'preact/hooks'
import { api } from '../api'
import { logout, requireOnline } from '../actions'
import { closeModal, errorToast, modal, settings, theme, toast, type Settings as S } from '../store'
import { formatDate } from '../util'
import { commands, showKeys } from '../commands'
import { Modal } from './Modal'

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
    if (!requireOnline()) return
    setSaving(true)
    try {
      settings.value = await api.saveSettings(draft)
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
            <h4>Appearance</h4>
            <div class="setting">
              <div>
                <div class="setting-label">Theme</div>
                <div class="setting-help">Stored on this device.</div>
              </div>
              <div class="segmented">
                {(['dark', 'light'] as const).map((t) => (
                  <button type="button" class={theme.value === t ? 'on' : ''} onClick={() => (theme.value = t)}>
                    {t === 'dark' ? 'Dark' : 'Light'}
                  </button>
                ))}
              </div>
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
                ['Open link in new tab', 'Mod+Click'],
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
            Log out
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
