// This device's session: the server token and the vault keys, kept in
// IndexedDB so the app opens (and works offline) without asking for the
// password every time. The keys are non-extractable CryptoKeys: code on this
// page can use them, but nothing can read their bytes back out. Signing out
// deletes them.
import type { VaultKeys } from './crypto'
import type { Account } from './store'

export type SavedSession = { token: string; user: Account; keys: VaultKeys }

const DB = 'tungsten'
const STORE = 'session'
const KEY = 'current'

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(d.transaction(STORE, mode).objectStore(STORE))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  } finally {
    d.close()
  }
}

export const loadSession = () => run<SavedSession | undefined>('readonly', (s) => s.get(KEY)).catch(() => undefined)
export const saveSession = (v: SavedSession) => run('readwrite', (s) => s.put(v, KEY))
export const clearSession = () => run('readwrite', (s) => s.delete(KEY)).catch(() => {})
