import { defineConfig, type Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// Where the API server is, baked into the build. Empty means the same origin
// as the app (what `npm run dev` does, proxying /api to a local server).
const API = (process.env.TUNGSTEN_SERVER ?? '').trim().replace(/\/+$/, '')
if (API && !/^https?:\/\/[^/]+$/.test(API)) throw new Error(`TUNGSTEN_SERVER should be an origin like https://notes-api.example.com, not "${API}"`)

// Emits dist/sw.js from src/sw.js, stamped with this build's version and the
// list of files to precache (everything except lazily loaded chunks, such as
// syntax highlighting for code-block languages, which are cached on first use).
function serviceWorker(): Plugin {
  return {
    name: 'tungsten-sw',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.values(bundle)
        .filter((f) => (f.type === 'chunk' ? !f.isDynamicEntry : !f.fileName.endsWith('.html')))
        .map((f) => '/' + f.fileName)
      const version = createHash('sha1').update(files.sort().join()).update(API).digest('hex').slice(0, 10)
      const source = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', version)
        .replace('__PRECACHE__', JSON.stringify(['/', ...files, '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png']))
        .replace('__API__', JSON.stringify(API))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

// Headers for whatever serves dist/ (Cloudflare reads _headers). The policy
// keeps the page to its own scripts and lets it talk only to the API server:
// even a bug that let text in a note inject markup couldn't load other code or
// send your decrypted notes anywhere else. wasm-unsafe-eval is for Argon2.
function headers(): Plugin {
  const csp = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    `connect-src 'self'${API ? ' ' + API : ''}`,
    'frame-src blob:',
    'object-src blob:',
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
  return {
    name: 'tungsten-headers',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: '_headers',
        source: [
          '/*',
          `  Content-Security-Policy: ${csp}`,
          '  X-Content-Type-Options: nosniff',
          '  Referrer-Policy: no-referrer',
          '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
          '/assets/*',
          '  Cache-Control: public, max-age=31536000, immutable',
          '',
        ].join('\n'),
      })
    },
  }
}

export default defineConfig({
  plugins: [serviceWorker(), headers()],
  define: { 'import.meta.env.VITE_API_URL': JSON.stringify(API) },
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  server: { proxy: { '/api': 'http://127.0.0.1:8740' } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
})
