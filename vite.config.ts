import { defineConfig, type Plugin } from 'vite'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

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
      const version = createHash('sha1').update(files.sort().join()).digest('hex').slice(0, 10)
      const source = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', version)
        .replace('__PRECACHE__', JSON.stringify(['/', ...files, '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png']))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

export default defineConfig({
  plugins: [serviceWorker()],
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  server: { proxy: { '/api': 'http://127.0.0.1:8740' } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
})
