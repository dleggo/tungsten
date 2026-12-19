# Tungsten

A self-hosted, Obsidian-style notes app, **end-to-end encrypted**. Notes are
encrypted on your devices before they're sent, so the server stores only
ciphertext: whoever runs it (or breaks into it) can't read your notes or even
see their names. Tungsten is a fast PWA for writing and linking them from any
browser or phone.

<p align="center">
  <img src="docs/screenshot-desktop.png" width="75%" alt="Tungsten on a desktop: the file tree, a note about a home server with tags, a callout, a table and a checklist, and the notes that link to it">
  <img src="docs/screenshot-mobile.png" width="21.6%" alt="Tungsten on a phone: a sourdough recipe with tags, a link, a checklist and a callout">
</p>

- **Live preview editor**: markdown renders as you type; the raw syntax shows only where your cursor is
- **`[[Wikilinks]]`** with autocomplete (including `[[Note#Heading]]`), aliases, backlinks and unlinked mentions
- **Graph view**: the whole vault, or the current note's neighborhood
- **Full-text search**, **command palette** (Ctrl+P) and **quick switcher** (Ctrl+O)
- **Split panes**, each with its own back/forward history
- **Daily notes and templates** (`{{date}}`, `{{time}}`, `{{title}}`, `{{date:dddd, MMMM D}}`)
- **Images and embeds**: paste or drop images, `![[Note]]` shows a note inline, `![[image.png|300]]` sizes images
- **Note history**: snapshots as you edit, with a diff view and one-click restore
- **Callouts, tables, tasks, code highlighting, `==highlights==`, `#tags`**, YAML frontmatter
- **Renames update links** across the vault
- **Live sync** between open devices
- **Installable PWA** that keeps working **read-only offline**
- **Accounts**: invite people by link; each person has their own encrypted vault
- **Import and export**: bring in an Obsidian vault folder, and export everything as a zip of plain markdown that Obsidian can open

## How the encryption works

Your password never leaves your device. It's stretched with Argon2id into keys
that unlock your vault key, which encrypts every note, attachment and file name
with AES-256-GCM. The server only gets a login key derived from your password,
which can't decrypt anything. [PROTOCOL.md](PROTOCOL.md) has the details,
including what the server can still see (sizes and timing, not content).

The web app and the server are hosted separately: the app as a Cloudflare
Worker, the server wherever you like. The code that handles your keys never
comes from the machine that stores your data, so a compromised server can't
serve your browser a version that leaks them.

Some consequences:

- **Nobody can reset your password**, not even an admin. At sign-up you get a
  **recovery key**: keep it in a password manager. Losing both means losing the notes.
- Your notes aren't plain files on the server any more, so you can't sync that
  folder with Syncthing or open it in Obsidian. Use Settings → Export instead.

### Accounts

The first account is created with a setup code printed in the server's log, and
is an admin. Admins can invite people (a single-use link that's valid for a
week), make other admins, and deactivate or reactivate accounts. That's all:
they can't read anyone's notes.

A deactivated account keeps everything. Its owner can still sign in, read and
export their notes, but can't add or change anything until it's reactivated.

## Running it

There are two parts: the **server** (Docker, behind a Cloudflare tunnel), and the
**web app** (a Cloudflare Worker).

### The server

```sh
cp .env.example .env        # set TUNNEL_TOKEN
mkdir -p data
docker compose up -d --build
docker compose logs app     # shows the setup code for the first account
```

The server listens on `127.0.0.1:8740`. A `cloudflared` service publishes it through
your Cloudflare tunnel: point the tunnel's public hostname (say
`notes-api.example.com`) at `http://app:8740`. Set `TUNGSTEN_CLIENT_ORIGIN` to the
web app's address (say `https://notes.example.com`); only that origin may call the API.

### The web app

```sh
npm install
npx wrangler login
TUNGSTEN_SERVER=https://notes-api.example.com npm run deploy
```

This builds the app for that server and deploys it with the route in
`wrangler.jsonc`. Change that file's `routes` to your own domain first. The
build pins the API's address into the app's Content-Security-Policy, so the
app can't be pointed at another server without a new build.

### Moving from an older (unencrypted) Tungsten

The server no longer reads `data/vault`. It warns at startup while that folder
exists. To bring those notes in:

1. Create your account in the new app.
2. Go to Settings → Import a folder and pick a copy of `data/vault`. Notes and
   attachments are encrypted on your device as they're uploaded. Hidden
   folders like `.trash` and `.obsidian` are skipped. Note history from the old
   version isn't carried over.
3. Once everything is in, delete `data/vault`, `data/history` and `data/settings.json`.

### Run it behind a proxy

The server is designed to run behind a reverse proxy or tunnel (the bundled
`cloudflared`, Caddy, nginx, Traefik…) and not to be exposed to the internet directly.

- It takes the client address for its sign-in lockout from the `CF-Connecting-IP` /
  `X-Forwarded-For` headers, so the proxy in front must set them. Exposed directly,
  anyone can fake those headers and get unlimited password guesses.
- There's no rate limiting beyond the sign-in lockout, which is per address and doesn't
  stop guessing spread across many addresses. Put other protections in front, such as
  your proxy's rate limiting or Cloudflare's WAF.
- Long passwords matter even with encryption. Someone who steals `data/` can
  try guesses against a password offline. Argon2id makes each guess slow, but it
  can't save a short password.

### Data layout

```
data/
  accounts.json     usernames, key settings, hashed login keys, wrapped vault keys, invites
  sessions.json     signed-in sessions (hashed tokens)
  .server-secret    makes fake key settings for unknown usernames
  users/<id>/
    items/<item>/   each version of a note, file or folder, encrypted
    blobs/          attachments, encrypted
```

Back up `data/`, and that's everything. It's useless without the passwords or
recovery keys, so for a backup that doesn't depend on Tungsten, use Settings →
Export now and then.

## Developing

```sh
npm install
npm run dev:server    # API on :8740, data in ./data, setup code in its output
npm run dev           # Vite on :5173, proxies /api
npm run check         # typecheck client and server
```

The server is dependency-free TypeScript run directly by Node (`node server/index.ts`).
The frontend is Preact, CodeMirror 6, d3-force and hash-wasm (Argon2id), built with Vite.
Encryption uses the browser's WebCrypto.

## Keys

| | |
| --- | --- |
| Ctrl+O | Go to file (or create it) |
| Ctrl+P | Command palette |
| Ctrl+Shift+F | Search |
| Ctrl+G | Graph |
| Alt+N | New note |
| Alt+D | Today's daily note |
| Alt+T | Insert template |
| Alt+W | Close the split pane |
| Alt+← / Alt+→ | Back / forward |
| Alt+\\ | Split right |
| F2 | Rename |
| Ctrl+B / I / Shift+H / E | Bold / italic / highlight / code |
| Ctrl+Enter | Toggle checkbox |
| Ctrl+Click | Open a link to the right |

On a Mac, Ctrl is ⌘.

## License

Copyright (C) 2026 Derek Leggo

Tungsten is free software: you can redistribute it and/or modify it under the terms
of the [GNU General Public License, version 2](LICENSE) only (`GPL-2.0-only`), as
published by the Free Software Foundation. It comes with no warranty.
