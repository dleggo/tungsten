// Signing up, in and out, and keeping this device unlocked. Passwords and
// recovery keys never leave this file: they're turned into keys here, and only
// a login key derived from them goes to the server.
import { apiHooks, request, setToken } from './api'
import * as C from './crypto'
import { clearSession, loadSession, saveSession } from './keystore'
import { seedNotes } from './seed'
import { authed, me, type Account } from './store'
import * as vault from './vault'

/** The service worker's cache of (encrypted) vault data. */
export const DATA_CACHE = 'tungsten-data-v2'

/** At startup: unlock with this device's saved session, if there is one. */
export async function resume(): Promise<boolean> {
  const s = await loadSession()
  if (!s?.token || !s.keys) return false
  setToken(s.token)
  vault.setKeys(s.keys)
  me.value = s.user
  return true
}

async function begin(token: string, user: Account, vaultKey: Uint8Array<ArrayBuffer>) {
  const keys = await C.vaultKeys(vaultKey)
  vaultKey.fill(0)
  setToken(token)
  vault.setKeys(keys)
  me.value = user
  await saveSession({ token, user, keys }).catch((e) => console.warn('tungsten: couldn’t keep the session on this device:', e))
}

const normalize = (username: string) => username.trim().toLowerCase()

export async function login(username: string, password: string) {
  username = normalize(username)
  const previous = me.peek()?.username
  const { kdf } = await request<{ kdf: C.Kdf }>('POST', '/api/prelogin', { username })
  const { auth, kek } = await C.passwordKeys(password, kdf)
  const r = await request<{ token: string; user: Account; wrappedKey: string }>('POST', '/api/login', { username, auth })
  await begin(r.token, r.user, await C.unwrapKey(kek, r.wrappedKey))
  // Someone else was signed in here: start clean rather than mix their state in.
  if (previous && previous !== username) return location.reload()
  authed.value = true
}

/**
 * Create an account: the first with the setup code from the server's log (it
 * becomes an admin), any other with an invite. Returns the recovery key, which
 * the person has to keep; it's the only way back in without the password.
 */
export async function register(opts: { username: string; password: string; setupCode?: string; invite?: string }): Promise<string> {
  const kdf = C.newKdf()
  const { auth, kek } = await C.passwordKeys(opts.password, kdf)
  const vaultKey = C.newVaultKey()
  const code = C.newRecoveryCode()
  const rec = await C.recoveryKeys(code)
  const r = await request<{ token: string; user: Account }>('POST', '/api/register', {
    username: normalize(opts.username),
    kdf,
    auth,
    wrappedKey: await C.wrapKey(kek, vaultKey),
    recovery: { auth: rec.auth, wrappedKey: await C.wrapKey(rec.kek, vaultKey) },
    setupCode: opts.setupCode,
    invite: opts.invite,
  })
  await begin(r.token, r.user, vaultKey)
  await vault.seed(seedNotes).catch((e) => console.warn('tungsten: couldn’t add the welcome notes:', e))
  return code
}

/** Forgot the password: the recovery key unlocks the vault key, which gets sealed under a new password. */
export async function recover(username: string, code: string, password: string) {
  username = normalize(username)
  const rec = await C.recoveryKeys(code)
  const { wrappedKey } = await request<{ wrappedKey: string }>('POST', '/api/recover/start', { username, recoveryAuth: rec.auth })
  const vaultKey = await C.unwrapKey(rec.kek, wrappedKey)
  const kdf = C.newKdf()
  const next = await C.passwordKeys(password, kdf)
  const r = await request<{ token: string; user: Account }>('POST', '/api/recover/finish', {
    username,
    recoveryAuth: rec.auth,
    kdf,
    auth: next.auth,
    wrappedKey: await C.wrapKey(next.kek, vaultKey),
  })
  await begin(r.token, r.user, vaultKey)
  authed.value = true
}

/** New password: same vault key, sealed under the new one. Other devices get signed out. */
export async function changePassword(current: string, password: string) {
  const m = await request<{ kdf: C.Kdf; wrappedKey: string }>('GET', '/api/me')
  const old = await C.passwordKeys(current, m.kdf)
  let vaultKey: Uint8Array<ArrayBuffer>
  try {
    vaultKey = await C.unwrapKey(old.kek, m.wrappedKey)
  } catch {
    throw new Error('Your current password isn’t right.')
  }
  const kdf = C.newKdf()
  const next = await C.passwordKeys(password, kdf)
  await request('POST', '/api/account/password', { currentAuth: old.auth, kdf, auth: next.auth, wrappedKey: await C.wrapKey(next.kek, vaultKey) })
  vaultKey.fill(0)
}

/** Keep this device's idea of the account (admin? deactivated?) current. */
export async function setAccount(user: Account) {
  me.value = user
  const s = await loadSession()
  if (s) await saveSession({ ...s, user }).catch(() => {})
}

export async function refreshAccount() {
  try {
    await setAccount((await request<{ user: Account }>('GET', '/api/me')).user)
  } catch {}
}

/** Forget everything this device holds: token, keys and cached (encrypted) data. */
async function forgetDevice() {
  setToken(null)
  await clearSession()
  if ('caches' in window) await caches.delete(DATA_CACHE)
}

export async function signOut() {
  await request('POST', '/api/logout').catch(() => {})
  await forgetDevice()
  // Open notes, recently viewed ones and expanded folders hold note names: don't leave them behind.
  localStorage.removeItem('tungsten.layout')
  localStorage.removeItem('tungsten.recent')
  localStorage.removeItem('tungsten.expanded')
  location.reload()
}

// The server stopped accepting our token (expired, signed out elsewhere, or a
// password change): ask to sign in again. What's open stays in memory, so
// unsaved edits get saved once the same person is back.
apiHooks.unauthorized = () => {
  if (authed.peek() === false) return
  authed.value = false
  forgetDevice()
}

export const MIN_PASSWORD = 12
