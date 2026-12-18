// Talking to the server. It lives on its own origin (VITE_API_URL, set at build
// time; empty means this origin, as with the dev proxy), so these are plain
// cross-origin requests carrying the session token, with no cookies involved.
// Every request also carries this tab's client id, so the server can tag
// change events with who caused them and we can ignore our own echoes.

export const API = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')

export const clientId = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)

let token: string | null = null
export const setToken = (t: string | null) => void (token = t)
export const authHeader = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {})

export class ApiError extends Error {
  status: number
  body: any
  constructor(status: number, message: string, body?: any) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** Set by the store: called on 401s, on network loss/recovery, and when the account turns out deactivated. */
export const apiHooks = {
  unauthorized: () => {},
  network: (_online: boolean) => {},
  deactivated: () => {},
}

export async function request<T = any>(method: string, path: string, body?: unknown, opts: { raw?: boolean } = {}): Promise<T> {
  const headers: Record<string, string> = { 'X-Client-Id': clientId, ...authHeader() }
  let payload: BodyInit | undefined
  if (body instanceof Uint8Array) {
    headers['Content-Type'] = 'application/octet-stream'
    payload = body as Uint8Array<ArrayBuffer>
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(API + path, { method, headers, body: payload })
  } catch {
    apiHooks.network(false)
    throw new ApiError(0, 'You are offline')
  }
  // The service worker marks responses it answered from cache.
  // A 502/530 means the tunnel is up but the server isn't: as good as offline.
  apiHooks.network(!res.headers.get('X-From-Cache') && res.status < 502)
  if (res.ok && opts.raw) return new Uint8Array(await res.arrayBuffer()) as T
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  if (res.status === 401 && token) apiHooks.unauthorized()
  if (res.status === 403 && data?.deactivated) apiHooks.deactivated()
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText, data)
  return data
}

/**
 * Live updates as server-sent events, read from a fetch stream (EventSource
 * can't send the token). Resolves with 0 when the stream ends, or the HTTP
 * status if it couldn't start.
 */
export async function streamEvents(onOpen: () => void, onEvent: (e: any) => void, signal: AbortSignal): Promise<number> {
  const res = await fetch(API + '/api/events', { headers: { ...authHeader(), Accept: 'text/event-stream' }, signal, cache: 'no-store' })
  if (!res.ok || !res.body) return res.status
  onOpen()
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return 0
    buf += value
    for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
      const data = buf
        .slice(0, i)
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n')
      buf = buf.slice(i + 2)
      if (data) onEvent(JSON.parse(data))
    }
  }
}
