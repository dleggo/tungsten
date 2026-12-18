# Tungsten

A self-hosted, Obsidian-style notes app. Your notes are plain markdown files in
a folder on your server; Tungsten is a fast PWA for writing and linking them
from any browser or phone.

- **Live preview editor**: markdown renders as you type; the raw syntax shows only where your cursor is
- **`[[Wikilinks]]`** with autocomplete (including `[[Note#Heading]]`), aliases, backlinks and unlinked mentions
- **Graph view**: the whole vault, or the current note's neighborhood
- **Full-text search**, **command palette** (Ctrl+P) and **quick switcher** (Ctrl+O)
- **Tabs and split panes**, each tab with its own back/forward history
- **Daily notes and templates** (`{{date}}`, `{{time}}`, `{{title}}`, `{{date:dddd, MMMM D}}`)
- **Images and embeds**: paste or drop images, `![[Note]]` shows a note inline, `![[image.png|300]]` sizes images
- **Note history**: snapshots as you edit, with a diff view and one-click restore
- **Callouts, tables, tasks, code highlighting, `==highlights==`, `#tags`**, YAML frontmatter
- **Renames update links** across the vault
- **Live sync** between open devices; external edits to the folder (Syncthing, git, Obsidian itself) show up live
- **Installable PWA** that keeps working **read-only offline**
- **Single password** protects it all

The markup is Obsidian-compatible, so you can open the same folder in Obsidian at any time.

## Running it

```sh
cp .env.example .env        # set TUNGSTEN_PASSWORD and TUNNEL_TOKEN
mkdir -p data
docker compose up -d --build
```

The app listens on `127.0.0.1:8740`. A `cloudflared` service publishes it through
your Cloudflare tunnel: point the tunnel's public hostname at `http://app:8740`.

To use an existing vault, put it (or a symlink-free copy) at `data/vault` before starting.

### Run it behind a proxy

Tungsten is designed to run behind a reverse proxy or tunnel (the bundled
`cloudflared`, Caddy, nginx, Traefik…) and not to be exposed to the internet directly.

- It takes the client address for its login lockout from the `CF-Connecting-IP` /
  `X-Forwarded-For` headers, so the proxy in front must set them. Exposed directly,
  anyone can fake those headers and get unlimited password guesses.
- There's no rate limiting beyond the login lockout, which is per address and doesn't
  stop guessing spread across many addresses. On its own the server may be prone to
  DDoS and brute-force attempts, so put other protections in front, such as your
  proxy's rate limiting, Cloudflare's WAF, or Cloudflare Access.
- Use a long, random `TUNGSTEN_PASSWORD`. It's the only lock on your notes.

### Data layout

```
data/
  vault/            your notes and attachments, plain files
  vault/.trash/     deleted files land here, not gone
  history/          note snapshots, mirroring the vault's paths
  settings.json     folders for daily notes, templates, attachments
  .session-secret   signs login cookies (delete it to sign out everywhere)
```

Back up `data/`, and that's everything.

## Developing

```sh
npm install
TUNGSTEN_PASSWORD=dev npm run dev:server   # API on :8740, data in ./data
npm run dev                                # Vite on :5173, proxies /api
npm run check                              # typecheck client and server
```

The server is dependency-free TypeScript run directly by Node (`node server/index.ts`).
The frontend is Preact, CodeMirror 6 and d3-force, built with Vite.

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
| Alt+W / Alt+[ / Alt+] | Close / previous / next tab |
| Alt+← / Alt+→ | Back / forward |
| Alt+\\ | Split right |
| F2 | Rename |
| Ctrl+B / I / Shift+H / E | Bold / italic / highlight / code |
| Ctrl+Enter | Toggle checkbox |
| Ctrl+Click | Open a link in a new tab |

On a Mac, Ctrl is ⌘.

## License

Copyright (C) 2026 Derek Leggo

Tungsten is free software: you can redistribute it and/or modify it under the terms
of the [GNU General Public License, version 2](LICENSE) only (`GPL-2.0-only`), as
published by the Free Software Foundation. It comes with no warranty.
