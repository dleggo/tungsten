// End-to-end encryption. All of this runs on the device; the server only ever
// sees what these functions output. PROTOCOL.md describes the formats.
//
//   password ─Argon2id─▶ master ─HKDF─▶ login key     sent to the server, which stores a hash of it
//                               └─HKDF─▶ wrapping key  seals the vault key; never leaves the device
//   recovery key (random) ─HKDF─▶ a second login key and wrapping key, for resetting the password
//   vault key (random) ─HKDF─▶ data key  AES-256-GCM, encrypts every item and attachment
//                       └─HKDF─▶ id key    HMAC-SHA-256, turns a path into an opaque item id
import { argon2id } from 'hash-wasm'

type Bytes = Uint8Array<ArrayBuffer>
const enc = new TextEncoder()
const dec = new TextDecoder()
const subtle = globalThis.crypto.subtle

export const random = (n: number): Bytes => globalThis.crypto.getRandomValues(new Uint8Array(n))

export function toB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromB64(s: string): Bytes {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ── deriving keys ────────────────────────────────────────────────────────────

export type Kdf = { alg: 'argon2id'; salt: string; m: number; t: number; p: number }

// The server tells us how to derive a user's keys. A malicious one could ask
// for weak settings, making the login key it receives cheap to brute-force,
// so anything below this floor is refused before the password is touched.
const KDF_MIN = { m: 64 * 1024, t: 3 }
const KDF_MAX = { m: 1024 * 1024, t: 20, p: 8 }

export const newKdf = (): Kdf => ({ alg: 'argon2id', salt: toB64(random(16)), m: 64 * 1024, t: 3, p: 1 })

function checkKdf(k: Kdf) {
  const ok =
    k?.alg === 'argon2id' &&
    k.m >= KDF_MIN.m &&
    k.m <= KDF_MAX.m &&
    k.t >= KDF_MIN.t &&
    k.t <= KDF_MAX.t &&
    k.p >= 1 &&
    k.p <= KDF_MAX.p &&
    fromB64(k.salt).length >= 16
  if (!ok) throw new Error('The server asked for key settings weaker than this app allows, so it stopped before using your password.')
}

async function hkdf(ikm: Uint8Array, info: string): Promise<Bytes> {
  const key = await subtle.importKey('raw', new Uint8Array(ikm), 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) }, key, 256))
}

const aesKey = (raw: Bytes) => subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** What a password or recovery key unlocks: a login key for the server, and a key that opens the vault key. */
export type Unlock = { auth: string; kek: CryptoKey }

export async function passwordKeys(password: string, kdf: Kdf): Promise<Unlock> {
  checkKdf(kdf)
  const master = await argon2id({
    password: password.normalize('NFC'),
    salt: fromB64(kdf.salt),
    iterations: kdf.t,
    memorySize: kdf.m,
    parallelism: kdf.p,
    hashLength: 32,
    outputType: 'binary',
  })
  return { auth: toB64(await hkdf(master, 'tungsten/v1/login')), kek: await aesKey(await hkdf(master, 'tungsten/v1/wrap')) }
}

// Recovery keys: 160 random bits in Crockford base32, 8 groups of 4.
const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export function newRecoveryCode(): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of random(20)) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  return out.match(/.{4}/g)!.join('-')
}

function parseRecoveryCode(code: string): Bytes {
  const s = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (s.length !== 32 || [...s].some((c) => !BASE32.includes(c))) throw new Error('That doesn’t look like a recovery key. It’s 32 letters and digits.')
  const out = new Uint8Array(20)
  let bits = 0
  let value = 0
  let i = 0
  for (const c of s) {
    value = (value << 5) | BASE32.indexOf(c)
    bits += 5
    if (bits >= 8) {
      out[i++] = (value >>> (bits - 8)) & 255
      bits -= 8
    }
  }
  return out
}

export async function recoveryKeys(code: string): Promise<Unlock> {
  const raw = parseRecoveryCode(code)
  return { auth: toB64(await hkdf(raw, 'tungsten/v1/recovery-login')), kek: await aesKey(await hkdf(raw, 'tungsten/v1/recovery-wrap')) }
}

// ── sealing ──────────────────────────────────────────────────────────────────
// AES-256-GCM with a random 96-bit nonce, stored as nonce ‖ ciphertext ‖ tag.
// The associated data says what kind of thing it is, so one can't pass for another.

async function seal(key: CryptoKey, plain: Bytes, aad: string): Promise<Bytes> {
  const iv = random(12)
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, plain))
  const out = new Uint8Array(12 + ct.length)
  out.set(iv)
  out.set(ct, 12)
  return out
}

async function open(key: CryptoKey, sealed: Bytes, aad: string): Promise<Bytes> {
  if (sealed.length < 28) throw new Error('too short to be sealed data')
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: enc.encode(aad) }, key, sealed.subarray(12)))
}

export const newVaultKey = () => random(32)

export async function wrapKey(kek: CryptoKey, vaultKey: Bytes): Promise<string> {
  return toB64(await seal(kek, vaultKey, 'tungsten/v1/vault-key'))
}

export async function unwrapKey(kek: CryptoKey, wrapped: string): Promise<Bytes> {
  try {
    return await open(kek, fromB64(wrapped), 'tungsten/v1/vault-key')
  } catch {
    throw new Error('Couldn’t unlock your vault key with that.')
  }
}

/** The keys everything is encrypted with. Non-extractable: usable here, but their bytes can't be read out. */
export type VaultKeys = { data: CryptoKey; ids: CryptoKey }

export async function vaultKeys(vaultKey: Bytes): Promise<VaultKeys> {
  const base = await subtle.importKey('raw', vaultKey, 'HKDF', false, ['deriveKey'])
  const info = (s: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(s) })
  return {
    data: await subtle.deriveKey(info('tungsten/v1/data'), base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
    ids: await subtle.deriveKey(info('tungsten/v1/ids'), base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']),
  }
}

/** The opaque id for a name ("path:Notes/Idea.md", "settings"): the same name always gives the same id. */
export async function itemId(keys: VaultKeys, name: string): Promise<string> {
  return toB64(new Uint8Array(await subtle.sign('HMAC', keys.ids, enc.encode(name))).subarray(0, 16))
}

export const newId = () => toB64(random(16))

export async function sealItem(keys: VaultKeys, value: unknown): Promise<string> {
  return toB64(await seal(keys.data, enc.encode(JSON.stringify(value)), 'tungsten/v1/item'))
}

export async function openItem<T>(keys: VaultKeys, data: string): Promise<T> {
  return JSON.parse(dec.decode(await open(keys.data, fromB64(data), 'tungsten/v1/item')))
}

export const sealBlob = (keys: VaultKeys, id: string, bytes: Bytes) => seal(keys.data, bytes, 'tungsten/v1/blob/' + id)
export const openBlob = (keys: VaultKeys, id: string, sealed: Bytes) => open(keys.data, sealed, 'tungsten/v1/blob/' + id)
