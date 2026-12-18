// Signing in; creating an account (the first one with the server's setup code,
// any other from an invite link); resetting a forgotten password with the
// recovery key; and the one-time screen that shows a new account's recovery key.
import type { ComponentChildren } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { connectEvents, loadVault } from '../actions'
import { ApiError, request } from '../api'
import { login, MIN_PASSWORD, recover, register } from '../session'
import { authed, me } from '../store'

type Mode = 'login' | 'setup' | 'invite' | 'recover'

const inviteToken = () => new URLSearchParams(location.hash.slice(1)).get('invite')

function message(err: unknown) {
  if (err instanceof ApiError && err.status === 0) return 'Can’t reach the server.'
  return err instanceof Error ? err.message : String(err)
}

/** Signed in: open the vault. */
async function enter() {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  authed.value = true
  if (await loadVault()) connectEvents()
}

function useSubmit(fn: () => Promise<void>) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, submit }
}

function Card({ title, subtitle, wide, onSubmit, children }: { title: string; subtitle?: ComponentChildren; wide?: boolean; onSubmit?: () => void; children: ComponentChildren }) {
  return (
    <div class="login">
      <form
        class={'login-card' + (wide ? ' wide' : '')}
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit?.()
        }}
      >
        <img src="/icons/icon.svg" alt="" width={48} height={48} />
        <h1>{title}</h1>
        {subtitle && <p class="login-sub">{subtitle}</p>}
        {children}
      </form>
    </div>
  )
}

type FieldProps = {
  label: string
  hint?: ComponentChildren
  value: string
  set: (v: string) => void
  type?: 'text' | 'password'
  autoComplete?: string
  autoCapitalize?: 'none' | 'characters'
  autofocus?: boolean
  placeholder?: string
  mono?: boolean
}

// (Preact types inputs as a union keyed on `type`, hence the cast below.)
function Field({ label, hint, value, set, type = 'text', autoComplete, autoCapitalize, autofocus, placeholder, mono }: FieldProps) {
  return (
    <label class="login-field">
      <span>{label}</span>
      <input
        class={'text-input' + (mono ? ' mono' : '')}
        type={type as 'text'}
        value={value}
        onInput={(e) => set(e.currentTarget.value)}
        autoComplete={autoComplete}
        autoCapitalize={autoCapitalize}
        autofocus={autofocus}
        placeholder={placeholder}
        spellcheck={false}
      />
      {hint && <small>{hint}</small>}
    </label>
  )
}

function passwordProblem(password: string, confirm: string) {
  if (password && password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`
  if (confirm && confirm !== password) return 'The passwords don’t match.'
  return ''
}

export function Auth() {
  const [mode, setMode] = useState<Mode | null>(inviteToken() ? 'invite' : null)
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)
  useEffect(() => {
    if (mode) return
    request<{ setup: boolean }>('GET', '/api/config').then(
      (c) => setMode(c.setup ? 'setup' : 'login'),
      () => setMode('login'),
    )
  }, [])
  if (recoveryCode) return <RecoveryKey code={recoveryCode} />
  if (mode === 'setup' || mode === 'invite') return <Signup setup={mode === 'setup'} done={setRecoveryCode} go={setMode} />
  if (mode === 'recover') return <Recover go={setMode} />
  if (mode === 'login') return <Login go={setMode} />
  return <div class="loading">Loading…</div>
}

function Login({ go }: { go: (m: Mode) => void }) {
  const [username, setUsername] = useState(me.value?.username ?? '')
  const [password, setPassword] = useState('')
  const { busy, error, submit } = useSubmit(async () => {
    await login(username, password)
    await enter()
  })
  return (
    <Card title="Tungsten" onSubmit={submit}>
      <Field label="Username" autoComplete="username" autoCapitalize="none" autofocus={!username} value={username} set={setUsername} />
      <Field label="Password" type="password" autoComplete="current-password" autofocus={!!username} value={password} set={setPassword} />
      {error && <div class="login-error">{error}</div>}
      <button class="btn btn-accent" disabled={busy || !username || !password}>
        {busy ? 'Unlocking…' : 'Sign in'}
      </button>
      <button type="button" class="link-btn login-link" onClick={() => go('recover')}>
        Forgot your password?
      </button>
      <p class="login-note">Your notes are encrypted on this device. Your password never leaves it.</p>
    </Card>
  )
}

function Signup({ setup, done, go }: { setup: boolean; done: (code: string) => void; go: (m: Mode) => void }) {
  const invite = inviteToken()
  const [inviteError, setInviteError] = useState('')
  const [code, setCode] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  useEffect(() => {
    if (!setup) request('POST', '/api/invite/check', { invite }).catch((e) => setInviteError(message(e)))
  }, [])
  const problem = passwordProblem(password, confirm)
  const { busy, error, submit } = useSubmit(async () => {
    if (problem || password !== confirm) throw new Error(problem || 'The passwords don’t match.')
    done(await register({ username, password, setupCode: setup ? code : undefined, invite: setup ? undefined : (invite ?? undefined) }))
  })
  if (inviteError)
    return (
      <Card title="This invite doesn’t work" subtitle={inviteError}>
        <button
          type="button"
          class="btn"
          onClick={() => {
            history.replaceState(null, '', location.pathname)
            location.reload()
          }}
        >
          Go to sign in
        </button>
      </Card>
    )
  return (
    <Card
      title={setup ? 'Set up Tungsten' : 'You’re invited to Tungsten'}
      subtitle={
        setup
          ? 'Create the first account. It’s an admin, so it can invite other people.'
          : 'Create your account. Your notes are encrypted on your own devices, so nobody else can read them, not even whoever runs the server.'
      }
      onSubmit={submit}
    >
      {setup && <Field label="Setup code" hint="The server prints it in its log when it starts." autoComplete="off" autofocus value={code} set={setCode} />}
      <Field label="Username" autoComplete="username" autoCapitalize="none" autofocus={!setup} value={username} set={setUsername} />
      <Field
        label="Password"
        type="password"
        autoComplete="new-password"
        hint={`At least ${MIN_PASSWORD} characters. It’s what encrypts your notes, so nobody can reset it for you; you’ll get a recovery key next.`}
        value={password}
        set={setPassword}
      />
      <Field label="Confirm password" type="password" autoComplete="new-password" value={confirm} set={setConfirm} />
      {(error || problem) && <div class="login-error">{error || problem}</div>}
      <button class="btn btn-accent" disabled={busy || !username || !password || !confirm || (setup && !code)}>
        {busy ? 'Creating your keys…' : 'Create account'}
      </button>
      {!setup && (
        <button type="button" class="link-btn login-link" onClick={() => go('login')}>
          I already have an account
        </button>
      )}
    </Card>
  )
}

function Recover({ go }: { go: (m: Mode) => void }) {
  const [username, setUsername] = useState(me.value?.username ?? '')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const problem = passwordProblem(password, confirm)
  const { busy, error, submit } = useSubmit(async () => {
    if (problem || password !== confirm) throw new Error(problem || 'The passwords don’t match.')
    await recover(username, code, password)
    await enter()
  })
  return (
    <Card title="Reset your password" subtitle="Your recovery key unlocks your notes and sets a new password. Your other devices will be signed out." onSubmit={submit}>
      <Field label="Username" autoComplete="username" autoCapitalize="none" value={username} set={setUsername} />
      <Field label="Recovery key" mono placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" autoComplete="off" autoCapitalize="characters" value={code} set={setCode} />
      <Field label="New password" type="password" autoComplete="new-password" hint={`At least ${MIN_PASSWORD} characters.`} value={password} set={setPassword} />
      <Field label="Confirm new password" type="password" autoComplete="new-password" value={confirm} set={setConfirm} />
      {(error || problem) && <div class="login-error">{error || problem}</div>}
      <button class="btn btn-accent" disabled={busy || !username || !code || !password || !confirm}>
        {busy ? 'Unlocking…' : 'Reset password'}
      </button>
      <button type="button" class="link-btn login-link" onClick={() => go('login')}>
        Back to sign in
      </button>
    </Card>
  )
}

function RecoveryKey({ code }: { code: string }) {
  const [saved, setSaved] = useState(false)
  const [copied, setCopied] = useState(false)
  const username = me.value?.username ?? ''
  const download = () => {
    const text =
      `Tungsten recovery key\n\nUsername: ${username}\nApp: ${location.origin}\nRecovery key: ${code}\n\n` +
      'This resets your password if you forget it. Anyone with it and your username can get into your notes, so keep it somewhere safe and private.\n'
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    a.download = `tungsten-recovery-key-${username}.txt`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }
  return (
    <Card
      title="Save your recovery key"
      wide
      subtitle="If you forget your password, this key is the only way back into your notes. Nobody can reset it for you, not even the server’s admin. Keep it somewhere safe, like a password manager."
      onSubmit={enter}
    >
      <div class="recovery-key">
        {code.slice(0, 19)}
        <br />
        {code.slice(20)}
      </div>
      <div class="login-row">
        <button type="button" class="btn" onClick={() => navigator.clipboard?.writeText(code).then(() => setCopied(true))}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" class="btn" onClick={download}>
          Download
        </button>
      </div>
      <label class="toggle login-check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.currentTarget.checked)} /> I’ve saved my recovery key somewhere safe
      </label>
      <button class="btn btn-accent" disabled={!saved}>
        Continue
      </button>
    </Card>
  )
}
