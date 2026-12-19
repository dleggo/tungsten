import { render } from 'preact'
import { openLink, uploadFiles } from './actions'
import { searchTag } from './commands'
import { editorHooks } from './editor/hooks'
import { liveViews, localEdit, noteText, hasUnsaved, saveAll } from './notes'
import { App } from './components/App'
import '@fontsource-variable/newsreader/wght.css'
import '@fontsource-variable/newsreader/wght-italic.css'
import './styles.css'

// Wire the editor to the rest of the app.
editorHooks.openLink = (target, view, newTab) => openLink(target, view ? (liveViews.get(view) ?? null) : null, newTab)
editorHooks.searchTag = searchTag
editorHooks.upload = (list, view) => uploadFiles(list, view)
editorHooks.changed = localEdit
editorHooks.noteText = noteText
editorHooks.pathOf = (view) => liveViews.get(view)

addEventListener('beforeunload', (e) => {
  if (!hasUnsaved()) return
  saveAll()
  e.preventDefault()
})

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker:', e))
}

render(<App />, document.getElementById('app')!)
