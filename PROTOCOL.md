# Tungsten protocol, version 1

How a Tungsten client and server talk to each other. The server stores accounts
and ciphertext. It never receives a password, a key or anything readable. All
encryption happens in the client, which is served from somewhere else (a
Cloudflare Worker), so a compromised server can't send your browser code that
steals your keys.

The reference implementations are `src/crypto.ts` and `src/vault.ts` (client) and
`server/` (server).

## What the server can and can't learn

It can see:

- usernames, which accounts are admins or deactivated, and when each account was created
- how many items each account has, their sizes, and when they change
- which items change together (a batch), and which item replaced which in a move
- the IP addresses of connecting clients

It can't see note text, file contents, note or folder names, folder structure,
links, tags or settings.

What it could still do, if compromised:

- **Withhold or roll back data.** It could delete items or serve an older
  version of one. Each item's ciphertext is authenticated and bound to its
  path, so the server can't forge items, change them or swap them around, but
  it can serve a stale copy that is still genuine. Keep backups: Settings →
  Export.
- **Guess passwords offline.** It holds a hash of each account's *login key*,
  which comes from the password through Argon2id (64 MiB, 3 passes). That makes
  every guess slow but not impossible, so a long password matters.
- **Lie about key settings.** It sends the Argon2id settings at sign-in. Clients
  refuse anything below 64 MiB and 3 passes, so it can't make guessing cheaper.

The client code is the trust anchor. Whoever controls the host that serves the
app (the Worker) could serve a client that leaks keys. That's why the app is
hosted apart from the server, which holds the data.

## Encodings

- **b64** means unpadded base64url (`A–Z a–z 0–9 - _`).
- **sealed(key, aad, plain)** = `nonce(12) ‖ ciphertext ‖ tag(16)`, using
  AES-256-GCM, a random 96-bit nonce and the UTF-8 string `aad` as associated
  data. The smallest possible sealed value is 28 bytes.
- **HKDF(ikm, info)** is HKDF-SHA-256 with an empty salt and 32 bytes of output.

## Keys

```
password ─Argon2id(kdf)─▶ master ─HKDF "tungsten/v1/login"──▶ login key     (sent to the server)
                                 └HKDF "tungsten/v1/wrap"───▶ wrapping key  (never leaves the device)

recovery key ─HKDF "tungsten/v1/recovery-login"─▶ recovery login key  (sent to the server)
             └HKDF "tungsten/v1/recovery-wrap"──▶ recovery wrapping key

vault key (32 random bytes) ─HKDF "tungsten/v1/data"─▶ data key (AES-256-GCM)
                            └HKDF "tungsten/v1/ids"──▶ id key   (HMAC-SHA-256)
```

- **Argon2id** settings are `{alg: "argon2id", salt: b64(≥16 bytes), m: KiB, t, p}`.
  Its output is 32 bytes, and the password is NFC-normalized UTF-8 with no length
  limit. New accounts use m = 65536, t = 3, p = 1. Clients must refuse
  m < 65536 or t < 3.
- **The vault key** is random and fixed for the life of the account. The server
  stores it twice:
  - `wrappedKey` = b64(sealed(wrapping key, "tungsten/v1/vault-key", vault key)), 60 bytes;
  - `recovery.wrappedKey` holds the same key, sealed under the recovery wrapping key.

  Changing the password only re-wraps the vault key, so nothing needs to be
  re-encrypted.
- **The recovery key** is 20 random bytes, written as 32 Crockford base32
  characters in groups of four: `XXXX-XXXX-…`. When reading one, ignore case,
  spaces and dashes, and read O as 0 and I or L as 1.
- **The login key** and the recovery login key are sent as b64 (32 bytes). The
  server stores only `scrypt(key, random salt)` of each.

## Items

Everything in a vault is an *item*: an opaque id plus a sealed JSON value.

| kind | value | id |
| --- | --- | --- |
| note | `{kind:"note", path, content, mtime}` | `itemId("path:" + path)` |
| file | `{kind:"file", path, size, mtime, type, blob}` | `itemId("path:" + path)` |
| folder | `{kind:"folder", path}` (only for empty folders) | `itemId("path:" + path)` |
| settings | `{kind:"settings", settings}` | `itemId("settings")` |

- `itemId(name)` = b64(first 16 bytes of HMAC(id key, UTF-8 name)). The same
  path always gives the same id, so the server can keep paths unique without
  knowing them.
- The item data is b64(sealed(data key, "tungsten/v1/item", UTF-8 JSON)).
- **After decrypting, check the id.** It must equal `itemId` of the item's own
  path (or of `"settings"`). Otherwise the server has filed it under the wrong
  id: reject the item.
- **Attachments.** A file's bytes are stored separately as a write-once blob,
  under a random 16-byte b64 id (`blob`). The blob's body is
  sealed(data key, "tungsten/v1/blob/" + blobId, bytes).

### Versions

Each account has one version counter that goes up by one for every write.
Each item's `v` is the counter value from its last write. `base` in a write
asks the server to check the item first:

| base | meaning |
| --- | --- |
| omitted | write unconditionally |
| `null` | the item must not exist (create only) |
| a number | the item must be at exactly this version |

## API

JSON over HTTPS. A signed-in request carries `Authorization: Bearer <token>`.
Errors look like `{error: "message", …}`. An optional `X-Client-Id` header (an
id the client picks at random) is echoed in events, so a client can ignore
its own changes.

The server allows cross-origin requests only from the origins in
`TUNGSTEN_CLIENT_ORIGIN`.

### Signed out

| request | body | response |
| --- | --- | --- |
| `GET /api/config` | | `{protocol: 1, setup: bool}`, where `setup` is true while there are no accounts |
| `POST /api/prelogin` | `{username}` | `{kdf}`. Unknown usernames get made-up settings that stay the same, so this doesn't reveal which accounts exist. |
| `POST /api/register` | `{username, kdf, auth, wrappedKey, recovery: {auth, wrappedKey}, setupCode \| invite}` | `{token, user}` |
| `POST /api/login` | `{username, auth}` | `{token, user, wrappedKey}` |
| `POST /api/invite/check` | `{invite}` | `{label, expires}` |
| `POST /api/recover/start` | `{username, recoveryAuth}` | `{wrappedKey}`, the recovery-wrapped vault key |
| `POST /api/recover/finish` | `{username, recoveryAuth, kdf, auth, wrappedKey}` | `{token, user}`. Signs out every other session. |

Registering:

- **The first account** needs the setup code from the server's log, and
  becomes an admin.
- **Every later account** needs an invite token, from the invite link's
  `#invite=…`.

Failed logins, recoveries and setup codes from one IP address lock that
address out for a while (HTTP 429). The lockout doubles after each further
failure.

`user` is `{id, username, admin, active, created}`.

### Signed in

| request | body | response |
| --- | --- | --- |
| `POST /api/logout` | | ends this session |
| `GET /api/me` | | `{user, kdf, wrappedKey}` |
| `POST /api/account/password` | `{currentAuth, kdf, auth, wrappedKey}` | signs out every other session |
| `GET /api/items` | | `{v, items: [{id, v, data}]}`. Has an ETag, so you can send `If-None-Match`. |
| `POST /api/batch` | `{ops}` | `{v, items: [{id, v}]}`, one entry per op |
| `GET /api/events` | | server-sent events, see below |
| `GET /api/items/:id/history` | | `[{v, time, size}]`, earlier versions, newest first |
| `GET /api/items/:id/versions/:v` | | `{data}` |
| `GET /api/trash` | | `[{id, v, time, data}]`: deleted items, each with its last content |
| `PUT /api/blobs/:id` | the sealed bytes | write-once; a second write is refused |
| `GET /api/blobs/:id` | | the sealed bytes |

#### Batches

A batch is all or nothing.

- **Ops:**
  - `{op: "put", id, base?, data, snapshot?}` creates or replaces an item.
  - `{op: "delete", id, base?}` deletes it; it stays in the trash and history.
  - `{op: "move", from, to, base?, data, snapshot?}` renames it. The item's
    history goes with it to the new id, and `data` is its new content, which
    holds the new path.
- **Conflicts.** If any op's `base` doesn't match, nothing is written and the
  response is `409 {conflicts: [{id, current: {id, v, data} | null}]}`. A move
  also conflicts if `from` doesn't exist or `to` already does.
- **Limits:**
  - each id may appear at most once in a batch
  - at most 5000 ops per batch
  - at most 16 MiB per item and 64 MiB per request
  - blobs can be up to 100 MiB
- **History.** When an item is replaced, its old version is kept if any of
  these hold:
  - it's the only one kept so far
  - it's at least five minutes newer than the last one kept
  - the write says `snapshot: true`

  `snapshot: false` discards it. The server keeps up to 200 versions per item.
- **Deactivated accounts.** If the account is deactivated, the server answers
  403 `{deactivated: true}` to batches and blob uploads.

#### Events

`GET /api/events` is a `text/event-stream`. Every message is a JSON `data:` line:

- `{type: "items", v, items: [{id, v, data?, deleted?}], moves: [[from, to]], origin?}`
  arrives after every batch. `origin` is the writer's `X-Client-Id`.
- `{type: "account", user}` arrives when an admin changes this account, so
  open devices switch to read-only (or back) at once.

The server closes the stream when the session ends.

### Admins

Admins can manage accounts. They can't read anyone's notes, and the server
couldn't show them any.

| request | body | response |
| --- | --- | --- |
| `GET /api/admin/users` | | `[user + {usage: bytes}]` |
| `GET /api/admin/invites` | | pending invites |
| `POST /api/admin/invites` | `{label?}` | `{token, expires}`: single use, valid for 7 days |
| `DELETE /api/admin/invites/:id` | | revokes the invite |
| `PATCH /api/admin/users/:id` | `{admin?, active?}` | the updated user |

- **A deactivated account** can still sign in, read, export and change its
  password, but it can't write anything.
- **Admins can't** deactivate themselves, or remove the last active admin.

## Sessions

Tokens are random, and the server stores only their SHA-256. A session lasts 90
days and is extended while in use. Signing out, changing the password or
recovering the account ends sessions server-side.

The client keeps its token and its vault keys in IndexedDB on the device. The
keys are stored as non-extractable WebCrypto keys, so the page can use them but
can't read their bytes out. Signing out deletes them, along with the cached
ciphertext.
