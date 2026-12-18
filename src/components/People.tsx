// For admins: invite people, make other admins, and deactivate or reactivate
// accounts. That's all an admin can do. Nobody, admins included, can read
// anyone else's notes, and deactivating never takes anyone's notes away.
import { useEffect, useState } from 'preact/hooks'
import { request } from '../api'
import { setAccount } from '../session'
import { closeModal, errorToast, me, modal, toast, type Account } from '../store'
import { timeAgo } from '../util'
import { Modal } from './Modal'

type Person = Account & { usage: number }
type Invite = { id: string; label: string; byName: string; created: number; expires: number }

export function showPeople() {
  // A fresh instance each time, so the lists reload even if it was already open.
  modal.value = <People key={Date.now()} />
}

const bytes = (n: number) =>
  n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : n < 1024 ** 3 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`

function People() {
  const [people, setPeople] = useState<Person[] | null>(null)
  const [invites, setInvites] = useState<Invite[]>([])
  const [label, setLabel] = useState('')
  const [link, setLink] = useState<{ url: string; label: string } | null>(null)
  const [asking, setAsking] = useState<{ id: string; what: 'deactivate' | 'step-down' } | null>(null)

  const load = () => {
    request<Person[]>('GET', '/api/admin/users').then((list) => setPeople(list.sort((a, b) => a.created - b.created)), errorToast)
    request<Invite[]>('GET', '/api/admin/invites').then(setInvites, errorToast)
  }
  useEffect(load, [])

  const createInvite = async (e: Event) => {
    e.preventDefault()
    try {
      const r = await request<{ token: string }>('POST', '/api/admin/invites', { label })
      // The token goes after #, so it's never sent to the server hosting the app.
      setLink({ url: `${location.origin}/#invite=${r.token}`, label: label.trim() })
      setLabel('')
      load()
    } catch (err) {
      errorToast(err)
    }
  }

  const update = async (p: Person, change: { admin?: boolean; active?: boolean }) => {
    setAsking(null)
    try {
      const u = await request<Person>('PATCH', `/api/admin/users/${p.id}`, change)
      setPeople((list) => list && list.map((x) => (x.id === u.id ? u : x)))
      if (u.id === me.value?.id) {
        const { usage: _, ...account } = u
        await setAccount(account)
        if (!u.admin) {
          closeModal()
          toast('You’re no longer an admin.')
        }
      }
    } catch (err) {
      errorToast(err)
    }
  }

  const revoke = async (i: Invite) => {
    try {
      await request('DELETE', `/api/admin/invites/${i.id}`)
      setInvites((list) => list.filter((x) => x.id !== i.id))
    } catch (err) {
      errorToast(err)
    }
  }

  return (
    <Modal class="people">
      <div class="history-head">
        <h3>People</h3>
        <button class="icon-btn" onClick={closeModal} title="Close">
          ✕
        </button>
      </div>
      <div class="settings-body">
        <p class="people-intro">
          Admins can invite people, make other admins, and deactivate accounts. Nobody, admins included, can read anyone else’s notes. A deactivated account keeps
          everything: its owner can still sign in, read and export their notes, but can’t add or change anything until it’s reactivated.
        </p>

        <h4>Invite someone</h4>
        <form class="invite-form" onSubmit={createInvite}>
          <input class="text-input" placeholder="Who it’s for (optional, only admins see this)" value={label} maxLength={80} onInput={(e) => setLabel(e.currentTarget.value)} />
          <button class="btn btn-accent">Create invite link</button>
        </form>
        {link && (
          <div class="invite-link">
            <div class="setting-help">Send this link{link.label ? ` to ${link.label}` : ''}. It works once and expires in 7 days.</div>
            <div class="invite-url">
              <code>{link.url}</code>
              <button class="btn" onClick={() => navigator.clipboard?.writeText(link.url).then(() => toast('Invite link copied'))}>
                Copy
              </button>
            </div>
          </div>
        )}

        {invites.length > 0 && (
          <>
            <h4>Pending invites</h4>
            {invites.map((i) => (
              <div class="person" key={i.id}>
                <div>
                  <div class="setting-label">{i.label || 'Unnamed invite'}</div>
                  <div class="setting-help">
                    Created by {i.byName} {timeAgo(i.created)} · expires {new Date(i.expires).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                  </div>
                </div>
                <div class="person-actions">
                  <button class="btn" onClick={() => revoke(i)}>
                    Revoke
                  </button>
                </div>
              </div>
            ))}
          </>
        )}

        <h4>Accounts</h4>
        {people === null && <div class="empty-hint">Loading…</div>}
        {people?.map((p) => {
          const self = p.id === me.value?.id
          const ask = asking?.id === p.id ? asking.what : null
          return (
            <div class="person" key={p.id}>
              <div>
                <div class="setting-label">
                  {p.username}
                  {self && <span class="badge">you</span>}
                  {p.admin && <span class="badge accent">admin</span>}
                  {!p.active && <span class="badge danger">deactivated</span>}
                </div>
                <div class="setting-help">
                  Joined {new Date(p.created).toLocaleDateString(undefined, { dateStyle: 'medium' })} · {bytes(p.usage)} stored
                </div>
              </div>
              <div class="person-actions">
                {ask ? (
                  <>
                    <span class="setting-help">{ask === 'deactivate' ? `Make ${p.username}’s notes read-only?` : 'Give up your admin rights?'}</span>
                    <button class="btn" onClick={() => setAsking(null)}>
                      Cancel
                    </button>
                    <button class="btn btn-danger" onClick={() => update(p, ask === 'deactivate' ? { active: false } : { admin: false })}>
                      {ask === 'deactivate' ? 'Deactivate' : 'Step down'}
                    </button>
                  </>
                ) : (
                  <>
                    <button class="btn" onClick={() => (self && p.admin ? setAsking({ id: p.id, what: 'step-down' }) : update(p, { admin: !p.admin }))}>
                      {p.admin ? 'Remove admin' : 'Make admin'}
                    </button>
                    {!self &&
                      (p.active ? (
                        <button class="btn" onClick={() => setAsking({ id: p.id, what: 'deactivate' })}>
                          Deactivate
                        </button>
                      ) : (
                        <button class="btn" onClick={() => update(p, { active: true })}>
                          Reactivate
                        </button>
                      ))}
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
