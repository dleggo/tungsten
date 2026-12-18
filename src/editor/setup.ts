// Assembles the editor: markdown with Obsidian syntax, live preview,
// [[link]] completion, image paste/drop, and a few formatting keys.
import { Annotation, EditorSelection, EditorState, Compartment, type Extension } from '@codemirror/state'
import { EditorView, keymap, drawSelection, dropCursor, placeholder, highlightSpecialChars, type Command } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { syntaxHighlighting, HighlightStyle, indentOnInput } from '@codemirror/language'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext } from '@codemirror/autocomplete'
import { search, searchKeymap } from '@codemirror/search'
import { classHighlighter, tags as t } from '@lezer/highlight'
import { files } from '../store'
import { headingsOf, linkText, resolve } from '../links'
import { dirname, isNote } from '../util'
import { obsidianMarkdown, obsidianTags } from './syntax'
import { livePreview, notePath, refreshPreview, setNotePath, trackFocus } from './preview'
import { editorHooks } from './hooks'

export { refreshPreview, setNotePath }
export const readOnly = new Compartment()
/** Marks edits that came from elsewhere (another tab, another device), so they aren't saved back. */
export const remoteEdit = Annotation.define<boolean>()

const markdownStyle = HighlightStyle.define([
  { tag: t.strong, class: 'tok-strong' },
  { tag: t.emphasis, class: 'tok-emphasis' },
  { tag: t.strikethrough, class: 'tok-strike' },
  { tag: t.processingInstruction, class: 'tok-mark' },
  { tag: t.quote, class: 'tok-quote' },
  { tag: t.monospace, class: 'tok-mono' },
  { tag: obsidianTags.highlight, class: 'tok-highlight' },
  { tag: obsidianTags.frontmatter, class: 'tok-frontmatter' },
])

// ── [[link]] completion ──────────────────────────────────────────────────────

function closeAndPlace(text: string) {
  return (view: EditorView, _c: Completion, from: number, to: number) => {
    const hasClose = view.state.sliceDoc(to, to + 2) === ']]'
    view.dispatch({
      changes: { from, to, insert: text + (hasClose ? '' : ']]') },
      selection: { anchor: from + text.length + 2 },
    })
  }
}

function linkCompletion(ctx: CompletionContext) {
  const m = ctx.matchBefore(/\[\[[^\[\]\n|]*$/)
  if (!m) return null
  const query = m.text.slice(2)
  const from = m.from + 2
  const hash = query.indexOf('#')
  if (hash >= 0) {
    // [[Note#  → that note's headings ([[#  → this note's).
    const name = query.slice(0, hash)
    const self = editorHooks.pathOf(ctx.view!)
    const path = name ? resolve(name, self) : self
    if (!path) return null
    return {
      from: from + hash + 1,
      options: headingsOf(editorHooks.noteText(path)).map((h) => ({ label: h.text, detail: 'H' + h.level, apply: closeAndPlace(h.text) })),
      validFor: /^[^\[\]\n|#]*$/,
    }
  }
  const options: Completion[] = []
  for (const p of files.keys()) {
    const label = linkText(p)
    options.push({ label, detail: dirname(p) || undefined, type: isNote(p) ? 'text' : 'file', boost: isNote(p) ? 1 : 0, apply: closeAndPlace(label) })
  }
  return { from, options, validFor: /^[^\[\]\n|#]*$/ }
}

// ── formatting commands ──────────────────────────────────────────────────────

const toggleWrap =
  (mark: string): Command =>
  (view) => {
    if (view.state.readOnly) return false
    const n = mark.length
    view.dispatch(
      view.state.changeByRange((r) => {
        const doc = view.state.doc
        const before = doc.sliceString(r.from - n, r.from)
        const after = doc.sliceString(r.to, r.to + n)
        if (before === mark && after === mark)
          return { changes: [{ from: r.from - n, to: r.from }, { from: r.to, to: r.to + n }], range: EditorSelection.range(r.from - n, r.to - n) }
        return { changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }], range: EditorSelection.range(r.from + n, r.to + n) }
      }),
    )
    return true
  }

const toggleTask: Command = (view) => {
  if (view.state.readOnly) return false
  const { state } = view
  const changes: { from: number; to?: number; insert: string }[] = []
  const seen = new Set<number>()
  for (const r of state.selection.ranges) {
    for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) {
      if (seen.has(l)) continue
      seen.add(l)
      const line = state.doc.line(l)
      const task = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/.exec(line.text)
      const item = /^(\s*(?:[-*+]|\d+[.)])\s+)/.exec(line.text)
      if (task) changes.push({ from: line.from + task[1].length, to: line.from + task[1].length + 1, insert: task[2] === ' ' ? 'x' : ' ' })
      else if (item) changes.push({ from: line.from + item[1].length, insert: '[ ] ' })
      else changes.push({ from: line.from + (/^\s*/.exec(line.text)?.[0].length ?? 0), insert: '- [ ] ' })
    }
  }
  view.dispatch({ changes })
  return true
}

// ── assembling it ────────────────────────────────────────────────────────────

const extensions: Extension[] = [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  dropCursor(),
  indentOnInput(),
  closeBrackets(),
  markdownLanguage.data.of({ closeBrackets: { brackets: ['(', '[', '{', '`'] } }),
  markdown({ base: markdownLanguage, codeLanguages: languages, extensions: obsidianMarkdown }),
  syntaxHighlighting(markdownStyle),
  syntaxHighlighting(classHighlighter),
  autocompletion({ override: [linkCompletion], icons: false }),
  search({ top: true }),
  EditorView.lineWrapping,
  placeholder('Start writing…'),
  EditorView.contentAttributes.of({ spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences' }),
  keymap.of([
    { key: 'Mod-b', run: toggleWrap('**') },
    { key: 'Mod-i', run: toggleWrap('*') },
    { key: 'Mod-Shift-h', run: toggleWrap('==') },
    { key: 'Mod-e', run: toggleWrap('`') },
    { key: 'Mod-Enter', run: toggleTask },
    ...closeBracketsKeymap,
    ...completionKeymap,
    ...searchKeymap,
    ...historyKeymap,
    ...defaultKeymap,
    indentWithTab,
  ]),
  EditorView.updateListener.of((u) => {
    if (u.docChanged && !u.transactions.some((tr) => tr.annotation(remoteEdit))) editorHooks.changed(u.view)
  }),
  EditorView.domEventHandlers({
    mousedown(e, view) {
      if (e.button !== 0) return false
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-link],[data-href],[data-tag]')
      if (!el) return false
      e.preventDefault()
      const newTab = e.ctrlKey || e.metaKey
      if (el.dataset.link !== undefined) editorHooks.openLink(el.dataset.link.split('|')[0], view, newTab)
      else if (el.dataset.tag) editorHooks.searchTag(el.dataset.tag)
      else if (el.dataset.href) {
        const href = el.dataset.href
        if (/^[a-z][a-z0-9+.-]*:/i.test(href)) window.open(href, '_blank', 'noopener')
        else editorHooks.openLink(decodeURI(href), view, newTab)
      }
      return true
    },
    paste(e, view) {
      const list = [...(e.clipboardData?.files ?? [])]
      if (!list.length) return false
      e.preventDefault()
      editorHooks.upload(list, view)
      return true
    },
    drop(e, view) {
      const list = [...(e.dataTransfer?.files ?? [])]
      if (!list.length) return false
      e.preventDefault()
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
      if (pos != null) view.dispatch({ selection: { anchor: pos } })
      editorHooks.upload(list, view)
      return true
    },
  }),
  trackFocus,
  livePreview,
  EditorView.theme({
    '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--accent)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      background: 'var(--selection) !important',
    },
    '.cm-tooltip': { background: 'var(--bg-secondary)', color: 'var(--text-normal)', border: '1px solid var(--border)', borderRadius: '8px', boxShadow: 'var(--shadow)', overflow: 'hidden' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--font-ui)', maxHeight: '16em', padding: '4px' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 10px', borderRadius: '5px', lineHeight: '1.5' },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: 'var(--bg-active)', color: 'var(--text-normal)' },
    '.cm-completionDetail': { color: 'var(--text-faint)', fontStyle: 'normal', marginLeft: '0.8em', fontSize: '0.85em' },
    '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--accent)', fontWeight: '600' },
    '.cm-panels': { background: 'var(--bg-secondary)', color: 'var(--text-normal)', position: 'sticky' },
    '.cm-panels-top': { borderBottom: '1px solid var(--border)' },
    '.cm-panel.cm-search': { padding: '6px 8px', fontFamily: 'var(--font-ui)', fontSize: '13px' },
    '.cm-panel.cm-search input, .cm-panel.cm-search button': { borderRadius: '5px', border: '1px solid var(--border)', background: 'var(--bg-primary)', color: 'var(--text-normal)', padding: '3px 8px', backgroundImage: 'none' },
    '.cm-panel.cm-search label': { fontSize: '12px', color: 'var(--text-muted)' },
    '.cm-searchMatch': { background: 'var(--highlight-bg)', outline: 'none' },
    '.cm-searchMatch-selected': { background: 'var(--accent-soft)', outline: '1px solid var(--accent)' },
  }),
]

export function createEditorState(doc: string, path: string, isReadOnly: boolean) {
  return EditorState.create({
    doc,
    extensions: [notePath.init(() => path), readOnly.of(EditorState.readOnly.of(isReadOnly)), extensions],
  })
}
