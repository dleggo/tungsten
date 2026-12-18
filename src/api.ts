// Thin fetch wrapper for the server API. Every request carries X-Tungsten
// (the server's CSRF check) and this tab's client id, so the server can tag
// change events with who caused them and we can ignore our own echoes.

export const clientId = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)

export class ApiError extends Error {
  status: number
  body: any
  constructor(status: number, message: string, body?: any) {
    super(message)
    this.status = status
    this.body = body
  }
}

/** Set by the store: called on 401s and on network loss/recovery. */
export const apiHooks = {
  unauthorized: () => {},
  network: (_online: boolean) => {},
}

async function request<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Tungsten': '1', 'X-Client-Id': clientId }
  let payload: BodyInit | undefined
  if (body instanceof Blob) payload = body
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' })
  } catch {
    apiHooks.network(false)
    throw new ApiError(0, 'You are offline')
  }
  // The service worker marks responses it answered from cache.
  // A 502/530 means the tunnel is up but the server isn't: as good as offline.
  apiHooks.network(!res.headers.get('X-From-Cache') && res.status < 502)
  const data = (res.headers.get('content-type') ?? '').includes('json') ? await res.json() : await res.text()
  if (res.status === 401 && !url.endsWith('/login')) apiHooks.unauthorized()
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText, data)
  return data
}

const q = encodeURIComponent

export const api = {
  vault: () => request('GET', '/api/vault'),
  saveNote: (path: string, content: string, baseHash: string | null | undefined, snapshot = false) =>
    request<{ path: string; hash: string; mtime: number; size: number }>('PUT', '/api/note', { path, content, baseHash, snapshot }),
  upload: (path: string, blob: Blob) => request<{ path: string }>('PUT', `/api/upload?path=${q(path)}`, blob),
  rename: (from: string, to: string) => request('POST', '/api/rename', { from, to }),
  remove: (path: string) => request('POST', '/api/delete', { path }),
  mkdir: (path: string) => request('POST', '/api/folder', { path }),
  history: (path: string) => request<{ id: string; time: number; size: number }[]>('GET', `/api/history?path=${q(path)}`),
  historyVersion: (path: string, id: string) => request<{ content: string }>('GET', `/api/history/version?path=${q(path)}&id=${q(id)}`),
  saveSettings: (s: object) => request('PUT', '/api/settings', s),
  login: (password: string) => request('POST', '/api/login', { password }),
  logout: () => request('POST', '/api/logout'),
}

export const fileUrl = (path: string, hash?: string) => `/api/file?path=${q(path)}${hash ? `&v=${q(hash)}` : ''}`
