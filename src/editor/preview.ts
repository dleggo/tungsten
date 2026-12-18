// Live preview: markdown renders in place, and the raw syntax comes back only
// where the cursor is (per element for inline syntax, per line for block
// markers). Built as a StateField because tables and embeds are block widgets.
import { EditorState, StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { fileUrl } from '../vault'
import { resolve, section, splitLink } from '../links'
import { calloutKind, renderInto } from '../markdown'
import { files } from '../store'
import { basename, extOf, isImage, isNote, stem } from '../util'
import { editorHooks } from './hooks'

/** Dispatch to re-render widgets after the vault changes (embeds, link targets). */
export const refreshPreview = StateEffect.define<null>()

const hide = Decoration.replace({})
const inlineCode = Decoration.mark({ class: 'cm-inline-code' })
const lineDecos = new Map<string, Decoration>()
const lineDeco = (cls: string) => {
  let d = lineDecos.get(cls)
  if (!d) lineDecos.set(cls, (d = Decoration.line({ class: cls })))
  return d
}
const sizeOf = (s: string) => {
  const m = /^(\d+)(?:x(\d+))?$/.exec(s.trim())
  return m ? { width: m[1], height: m[2] } : undefined
}

// ── widgets ──────────────────────────────────────────────────────────────────

class BulletWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-bullet'
    s.textContent = '•'
    return s
  }
}
const bullet = new BulletWidget()

class SepWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-wikilink cm-heading-sep'
    s.textContent = ' › '
    return s
  }
}
const headingSep = new SepWidget()

class HrWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-hr'
    return s
  }
}
const hr = new HrWidget()

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) {
    super()
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked && o.pos === this.pos
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'cm-task'
    box.checked = this.checked
    box.addEventListener('mousedown', (e) => e.preventDefault())
    box.addEventListener('click', (e) => {
      e.preventDefault()
      if (view.state.readOnly) return
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } })
    })
    return box
  }
  ignoreEvent() {
    return true
  }
}

/** An image from the web (`src` is a URL), or from the vault (`src` is its path, decrypted on demand). */
class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly size?: { width: string; height?: string }, readonly local = false, readonly hash = '') {
    super()
  }
  eq(o: ImageWidget) {
    return o.src === this.src && o.alt === this.alt && o.size?.width === this.size?.width && o.size?.height === this.size?.height && o.local === this.local && o.hash === this.hash
  }
  toDOM(view: EditorView) {
    const img = document.createElement('img')
    img.className = 'cm-image'
    if (!this.local) img.src = this.src
    else fileUrl(this.src)?.then((url) => (img.src = url), () => img.classList.add('is-broken'))
    img.alt = this.alt
    if (this.size) {
      img.width = Number(this.size.width)
      if (this.size.height) img.height = Number(this.size.height)
    }
    img.onload = img.onerror = () => view.requestMeasure()
    return img
  }
  ignoreEvent() {
    return false
  }
}

class MediaWidget extends WidgetType {
  constructor(readonly path: string, readonly hash: string) {
    super()
  }
  eq(o: MediaWidget) {
    return o.path === this.path && o.hash === this.hash
  }
  toDOM() {
    const ext = extOf(this.path)
    const url = fileUrl(this.path)
    if (/\.(mp3|wav|ogg|m4a|flac)$/.test(ext)) {
      const a = document.createElement('audio')
      a.controls = true
      url?.then((u) => (a.src = u), () => {})
      a.className = 'cm-media'
      return a
    }
    if (/\.(mp4|webm|mov)$/.test(ext)) {
      const v = document.createElement('video')
      v.controls = true
      url?.then((u) => (v.src = u), () => {})
      v.className = 'cm-media'
      return v
    }
    const a = document.createElement('a')
    a.className = 'cm-file-chip'
    a.download = basename(this.path)
    url?.then((u) => (a.href = u), () => {})
    a.textContent = '📎 ' + basename(this.path)
    return a
  }
  ignoreEvent() {
    return true
  }
}

class EmbedWidget extends WidgetType {
  constructor(readonly target: string, readonly subpath: string, readonly path: string | null, readonly hash: string) {
    super()
  }
  eq(o: EmbedWidget) {
    return o.target === this.target && o.subpath === this.subpath && o.path === this.path && o.hash === this.hash
  }
  toDOM(view: EditorView) {
    const box = document.createElement('div')
    box.className = 'cm-embed'
    const head = document.createElement('div')
    head.className = 'cm-embed-title'
    head.textContent = (this.path ? stem(this.path) : this.target) + (this.subpath ? ' › ' + this.subpath.replace(/^[#^]/, '') : '')
    head.title = this.path ? 'Open note' : 'Create note'
    head.addEventListener('click', (e) => editorHooks.openLink(this.target + this.subpath, view, e.ctrlKey || e.metaKey))
    const body = document.createElement('div')
    body.className = 'markdown-rendered'
    if (!this.path) {
      body.innerHTML = '<p class="cm-embed-missing">Not created yet. Click the title to create it.</p>'
    } else {
      const text = editorHooks.noteText(this.path)
      const part = this.subpath.startsWith('#') ? section(text, this.subpath.slice(1)) : text
      renderInto(body, part ?? `*No heading "${this.subpath.slice(1)}" in this note.*`, this.path)
    }
    body.addEventListener('mousedown', (e) => e.preventDefault())
    body.addEventListener('click', (e) => clickRendered(e, view))
    box.append(head, body)
    return box
  }
  ignoreEvent() {
    return true
  }
}

class TableWidget extends WidgetType {
  constructor(readonly source: string, readonly from: number) {
    super()
  }
  eq(o: TableWidget) {
    return o.source === this.source
  }
  toDOM(view: EditorView) {
    const box = document.createElement('div')
    box.className = 'cm-table-widget markdown-rendered'
    renderInto(box, this.source, editorHooks.pathOf(view))
    box.title = 'Click to edit'
    box.addEventListener('mousedown', (e) => {
      if ((e.target as HTMLElement).closest('a')) return
      e.preventDefault()
      // Put the cursor in the table, which reveals its source.
      const pos = view.posAtDOM(box)
      view.dispatch({ selection: { anchor: pos } })
      view.focus()
    })
    box.addEventListener('click', (e) => clickRendered(e, view))
    return box
  }
  ignoreEvent() {
    return true
  }
}

class CalloutHeadWidget extends WidgetType {
  constructor(readonly type: string, readonly showName: boolean) {
    super()
  }
  eq(o: CalloutHeadWidget) {
    return o.type === this.type && o.showName === this.showName
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-callout-icon'
    s.dataset.kind = calloutKind(this.type)
    if (this.showName) s.textContent = this.type[0].toUpperCase() + this.type.slice(1)
    return s
  }
}

/** Links inside rendered HTML (embeds, tables) navigate like editor links. */
export function clickRendered(e: MouseEvent, view: EditorView | null) {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  if (a.dataset.target !== undefined) {
    e.preventDefault()
    editorHooks.openLink(a.dataset.target, view, e.ctrlKey || e.metaKey)
  } else if (a.dataset.tag) {
    e.preventDefault()
    editorHooks.searchTag(a.dataset.tag)
  }
}

// ── building decorations ─────────────────────────────────────────────────────

const INLINE_MARKS = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'HighlightMark'])

function build(state: EditorState): DecorationSet {
  const out: Range<Decoration>[] = []
  const doc = state.doc
  // Syntax only shows where the cursor is while the editor has focus.
  const sel = state.field(hasFocus, false) ? state.selection.ranges : []
  const focus = new Set<number>()
  for (const r of sel) for (let l = doc.lineAt(r.from).number, e = doc.lineAt(r.to).number; l <= e; l++) focus.add(l)
  const onLine = (pos: number) => focus.has(doc.lineAt(pos).number)
  const linesFocused = (from: number, to: number) => {
    for (let l = doc.lineAt(from).number, e = doc.lineAt(to).number; l <= e; l++) if (focus.has(l)) return true
    return false
  }
  const touches = (from: number, to: number) => sel.some((r) => r.from <= to && r.to >= from)
  // Last line of a block node (its end can sit just past a trailing newline).
  const endLine = (n: { from: number; to: number }) => doc.lineAt(n.to > n.from && doc.sliceString(n.to - 1, n.to) === '\n' ? n.to - 1 : n.to)
  const calloutHeads = new Set<number>()

  syntaxTree(state).iterate({
    enter: (n) => {
      const node = n.node
      switch (n.name) {
        case 'Frontmatter': {
          for (let l = doc.lineAt(n.from).number, e = endLine(n).number; l <= e; l++) out.push(lineDeco('cm-fm').range(doc.line(l).from))
          return false
        }

        case 'ATXHeading1': case 'ATXHeading2': case 'ATXHeading3':
        case 'ATXHeading4': case 'ATXHeading5': case 'ATXHeading6':
        case 'SetextHeading1': case 'SetextHeading2':
          out.push(lineDeco(`cm-h cm-h${n.name.slice(-1)}`).range(doc.lineAt(n.from).from))
          return

        case 'HeaderMark': {
          const parent = node.parent!
          if (parent.name.startsWith('Setext') || onLine(n.from)) return
          let from = n.from
          let to = n.to
          if (from === parent.from) {
            if (doc.sliceString(to, to + 1) === ' ') to++
          } else {
            while (from > parent.from && doc.sliceString(from - 1, from) === ' ') from--
          }
          if (to > from) out.push(hide.range(from, to))
          return
        }

        case 'InlineCode':
          out.push(inlineCode.range(n.from, n.to))
        // falls through
        case 'Emphasis': case 'StrongEmphasis': case 'Strikethrough': case 'Highlight':
          if (!touches(n.from, n.to)) for (let c = node.firstChild; c; c = c.nextSibling) if (INLINE_MARKS.has(c.name)) out.push(hide.range(c.from, c.to))
          return

        case 'Link': {
          const url = node.getChild('URL')
          const marks = node.getChildren('LinkMark')
          if (!url || marks.length < 2 || touches(n.from, n.to)) return
          const textFrom = marks[0].to
          const textTo = marks[1].from
          if (textTo <= textFrom) return
          out.push(hide.range(n.from, textFrom))
          out.push(Decoration.mark({ class: 'cm-link', attributes: { 'data-href': doc.sliceString(url.from, url.to) } }).range(textFrom, textTo))
          out.push(hide.range(textTo, n.to))
          return false
        }

        case 'URL':
        case 'Autolink': {
          if (node.parent?.name === 'Link' || node.parent?.name === 'Image' || node.parent?.name === 'Autolink') return
          const href = doc.sliceString(n.from, n.to).replace(/^<|>$/g, '')
          out.push(Decoration.mark({ class: 'cm-url', attributes: onLine(n.from) ? {} : { 'data-href': href } }).range(n.from, n.to))
          return false
        }

        case 'Image': {
          if (touches(n.from, n.to)) return false
          const url = node.getChild('URL')
          if (!url) return false
          const marks = node.getChildren('LinkMark')
          const [alt, size = ''] = (marks.length >= 2 ? doc.sliceString(marks[0].to, marks[1].from) : '').split('|')
          const src = doc.sliceString(url.from, url.to)
          let widget: ImageWidget
          if (/^(https?|data|blob):/i.test(src)) widget = new ImageWidget(src, alt, sizeOf(size))
          else {
            const p = resolve(src, editorPath)
            if (!p) return false
            widget = new ImageWidget(p, alt, sizeOf(size), true, files.get(p)?.hash)
          }
          out.push(Decoration.replace({ widget }).range(n.from, n.to))
          return false
        }

        case 'WikiLink': {
          const inner = doc.sliceString(n.from + 2, n.to - 2)
          const { target, subpath } = splitLink(inner)
          const ok = target ? resolve(target, editorPath) : !!subpath
          const cls = ok ? 'cm-wikilink' : 'cm-wikilink cm-unresolved'
          if (touches(n.from, n.to)) {
            out.push(Decoration.mark({ class: cls + ' cm-wikilink-raw' }).range(n.from, n.to))
            return false
          }
          const bar = inner.indexOf('|')
          const textFrom = bar >= 0 && bar < inner.length - 1 ? n.from + 3 + bar : n.from + 2
          const mark = Decoration.mark({ class: cls, attributes: { 'data-link': inner } })
          out.push(hide.range(n.from, textFrom))
          const hash = bar < 0 && target ? inner.indexOf('#') : -1
          if (hash > 0) {
            const at = n.from + 2 + hash
            out.push(mark.range(textFrom, at), Decoration.replace({ widget: headingSep }).range(at, at + 1), mark.range(at + 1, n.to - 2))
          } else out.push(mark.range(textFrom, n.to - 2))
          out.push(hide.range(n.to - 2, n.to))
          return false
        }

        case 'Embed':
          embed(node)
          return false

        case 'HashTag':
          out.push(Decoration.mark({ class: 'cm-hashtag', attributes: onLine(n.from) ? {} : { 'data-tag': doc.sliceString(n.from, n.to) } }).range(n.from, n.to))
          return

        case 'Blockquote': {
          const first = doc.lineAt(n.from)
          const last = endLine(n)
          const m = /^\s*>\s*\[!([\w-]+)\][+-]?\s*(.*)$/.exec(first.text)
          const base = m ? `cm-callout cm-callout-${calloutKind(m[1].toLowerCase())}` : 'cm-quote'
          for (let l = first.number; l <= last.number; l++) {
            const cls = base + (l === first.number ? ' cm-block-first' : '') + (l === last.number ? ' cm-block-last' : '') + (m && l === first.number ? ' cm-callout-title' : '')
            out.push(lineDeco(cls).range(doc.line(l).from))
          }
          if (m && !onLine(first.from)) {
            calloutHeads.add(first.number)
            const titleAt = first.from + first.text.length - m[2].length
            out.push(Decoration.replace({ widget: new CalloutHeadWidget(m[1].toLowerCase(), !m[2]) }).range(first.from, titleAt))
          }
          return
        }

        case 'QuoteMark': {
          if (onLine(n.from) || calloutHeads.has(doc.lineAt(n.from).number)) return
          const to = doc.sliceString(n.to, n.to + 1) === ' ' ? n.to + 1 : n.to
          out.push(hide.range(n.from, to))
          return
        }

        case 'ListMark': {
          if (node.parent?.parent?.name !== 'BulletList' || node.nextSibling?.name === 'Task' || onLine(n.from)) return
          out.push(Decoration.replace({ widget: bullet }).range(n.from, n.to))
          return
        }

        case 'Task': {
          const marker = node.getChild('TaskMarker')
          const mark = node.prevSibling
          if (!marker) return
          const checked = /x/i.test(doc.sliceString(marker.from, marker.to))
          if (checked) out.push(lineDeco('cm-task-done').range(doc.lineAt(n.from).from))
          if (!onLine(n.from) && mark?.name === 'ListMark') {
            const to = doc.sliceString(marker.to, marker.to + 1) === ' ' ? marker.to + 1 : marker.to
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked, marker.from) }).range(mark.from, to))
          }
          return
        }

        case 'HorizontalRule':
          if (!onLine(n.from)) out.push(Decoration.replace({ widget: hr }).range(n.from, n.to))
          return false

        case 'FencedCode': {
          const first = doc.lineAt(n.from).number
          const last = endLine(n)
          const closed = last.number > first && /^\s*(`{3,}|~{3,})\s*$/.test(last.text)
          const active = linesFocused(n.from, last.to)
          for (let l = first; l <= last.number; l++) {
            let cls = 'cm-codeblock'
            if (l === first) cls += ' cm-block-first'
            if (l === last.number) cls += ' cm-block-last'
            if (!active && (l === first || (l === last.number && closed))) cls += ' cm-codefence'
            out.push(lineDeco(cls).range(doc.line(l).from))
          }
          // Outside the block, keep just the language label.
          if (!active) for (const mark of node.getChildren('CodeMark')) out.push(hide.range(mark.from, mark.to))
          return false
        }

        case 'Table': {
          const first = doc.lineAt(n.from)
          const last = endLine(n)
          if (linesFocused(first.from, last.to)) {
            for (let l = first.number; l <= last.number; l++) out.push(lineDeco('cm-table-raw').range(doc.line(l).from))
          } else {
            out.push(Decoration.replace({ widget: new TableWidget(doc.sliceString(first.from, last.to), first.from), block: true }).range(first.from, last.to))
          }
          return false
        }
      }
    },
  })

  function embed(node: SyntaxNode) {
    const inner = doc.sliceString(node.from + 3, node.to - 2)
    const { target, subpath, alias } = splitLink(inner)
    const path = resolve(target, editorPath)
    const raw = () => out.push(Decoration.mark({ class: 'cm-wikilink cm-wikilink-raw' + (path ? '' : ' cm-unresolved') }).range(node.from, node.to))
    if (path && !isNote(path)) {
      if (touches(node.from, node.to)) return raw()
      const hash = files.get(path)?.hash ?? ''
      const widget = isImage(path) ? new ImageWidget(path, target, sizeOf(alias), true, hash) : new MediaWidget(path, hash)
      out.push(Decoration.replace({ widget }).range(node.from, node.to))
      return
    }
    const line = doc.lineAt(node.from)
    if (onLine(node.from)) return raw()
    const widget = new EmbedWidget(target, subpath, path, path ? (files.get(path)?.hash ?? '') + editorHooks.noteText(path).length : '')
    if (line.text.trim() === doc.sliceString(node.from, node.to)) {
      out.push(Decoration.replace({ widget, block: true }).range(line.from, line.to))
    } else {
      // Embedded mid-sentence: show it as a link instead.
      const cls = path ? 'cm-wikilink' : 'cm-wikilink cm-unresolved'
      out.push(hide.range(node.from, node.from + 3))
      out.push(Decoration.mark({ class: cls, attributes: { 'data-link': target + subpath } }).range(node.from + 3, node.to - 2))
      out.push(hide.range(node.to - 2, node.to))
    }
  }

  return Decoration.set(out, true)
}

const focusEffect = StateEffect.define<boolean>()
const hasFocus = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(focusEffect)) return e.value
    return v
  },
})
export const trackFocus = [hasFocus, EditorView.focusChangeEffect.of((_state, focusing) => focusEffect.of(focusing))]

// Path of the note being built, for resolving relative links. Set around build().
let editorPath: string | undefined

export const notePath = StateField.define<string | undefined>({
  create: () => undefined,
  update: (v, tr) => {
    for (const e of tr.effects) if (e.is(setNotePath)) return e.value
    return v
  },
})
export const setNotePath = StateEffect.define<string | undefined>()

const run = (state: EditorState) => {
  editorPath = state.field(notePath, false)
  try {
    return build(state)
  } finally {
    editorPath = undefined
  }
}

export const livePreview = StateField.define<DecorationSet>({
  create: run,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(refreshPreview) || e.is(setNotePath) || e.is(focusEffect)) || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return run(tr.state)
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})
