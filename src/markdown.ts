// Markdown → sanitized HTML, used where a note is shown rendered rather than
// edited: embedded notes, tables, hover previews and history.
import { Marked, type Tokens } from 'marked'
import DOMPurify from 'dompurify'
import { resolve, splitLink } from './links'
import { basename, isImage, isNote, stem } from './util'
import { fileUrl } from './vault'

let currentFrom: string | undefined

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const sizeAttr = (s: string) => {
  const m = /^(\d+)(?:x(\d+))?$/.exec(s.trim())
  return m ? ` width="${m[1]}"${m[2] ? ` height="${m[2]}"` : ''}` : ''
}

const marked = new Marked({ gfm: true })

marked.use({
  extensions: [
    {
      name: 'wikilink',
      level: 'inline',
      start: (src: string) => src.match(/!?\[\[/)?.index,
      tokenizer(src: string) {
        const m = /^(!?)\[\[([^\[\]\n]+?)\]\]/.exec(src)
        if (m) return { type: 'wikilink', raw: m[0], embed: !!m[1], inner: m[2] }
      },
      renderer(tok) {
        const { target, subpath, alias } = splitLink(tok.inner)
        const path = resolve(target, currentFrom)
        if (tok.embed && path && isImage(path)) return `<img data-attachment="${esc(path)}" alt="${esc(target)}"${sizeAttr(alias)}>`
        const text = alias || (tok.embed ? (path ? stem(path) : target) : tok.inner.split('|')[0]) || subpath
        const cls = 'internal-link' + (path ? '' : ' is-unresolved') + (tok.embed ? ' embed-link' : '')
        return `<a href="#" class="${cls}" data-target="${esc(target + subpath)}">${esc(text)}</a>`
      },
    },
    {
      name: 'highlight',
      level: 'inline',
      start: (src: string) => src.match(/==[^=\s]/)?.index,
      tokenizer(src: string) {
        const m = /^==(?=[^=\s])([^\n]*?[^=\s])==(?!=)/.exec(src)
        if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) }
      },
      renderer(tok) {
        return `<mark>${this.parser.parseInline(tok.tokens ?? [])}</mark>`
      },
    },
    {
      name: 'hashtag',
      level: 'inline',
      start: (src: string) => {
        const m = /(^|[\s(])#[\p{L}\p{N}_\-/]*[\p{L}_\-/]/u.exec(src)
        return m ? m.index + m[1].length : undefined
      },
      tokenizer(src: string) {
        const m = /^#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/u.exec(src)
        if (m) return { type: 'hashtag', raw: m[0] }
      },
      renderer: (tok) => `<a href="#" class="tag" data-tag="${esc(tok.raw)}">${esc(tok.raw)}</a>`,
    },
  ],
  renderer: {
    image({ href, title, text }: Tokens.Image) {
      const [alt, size = ''] = text.split('|')
      const path = /^[a-z][a-z0-9+.-]*:/i.test(href) ? null : resolve(href, currentFrom)
      const src = path ? `data-attachment="${esc(path)}"` : `src="${esc(href)}"`
      return `<img ${src} alt="${esc(alt)}"${title ? ` title="${esc(title)}"` : ''}${sizeAttr(size)}>`
    },
    link({ href, tokens }: Tokens.Link) {
      const inner = this.parser.parseInline(tokens)
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return `<a href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>`
      return `<a href="#" class="internal-link" data-target="${esc(decodeURI(href))}">${inner}</a>`
    },
  },
})

/** Render markdown into `el`, turning `> [!type] Title` quotes into callouts. */
export function renderInto(el: HTMLElement, md: string, from?: string) {
  currentFrom = from
  // Frontmatter isn't content; drop it from rendered views.
  md = md.replace(/^---\s*\n[\s\S]*?\n(---|\.\.\.)\s*(\n|$)/, '')
  // Callouts are made by rewriting HTML, so that happens before sanitizing,
  // in an inert document where nothing loads or runs: rewriting HTML after
  // the sanitizer has seen it could bring back what it took out.
  const doc = new DOMParser().parseFromString(marked.parse(md, { async: false }) as string, 'text/html')
  makeCallouts(doc.body)
  el.innerHTML = DOMPurify.sanitize(doc.body.innerHTML, {
    ADD_ATTR: ['target', 'data-target', 'data-tag', 'data-attachment'],
    // A note's <style> would apply to the whole app, where a selector like
    // [title^="Health/"] with a background url() tells another server which
    // notes exist. (A style="" attribute can't select anything, so it stays.)
    FORBID_TAGS: ['style'],
  })
  fillAttachments(el)
  currentFrom = undefined
}

function makeCallouts(root: HTMLElement) {
  const doc = root.ownerDocument
  for (const bq of root.querySelectorAll('blockquote')) {
    const p = bq.firstElementChild
    const m = p?.tagName === 'P' ? /^\[!([\w-]+)\][+-]?[ \t]*([^\n]*)\n?/.exec(p.innerHTML) : null
    if (!p || !m) continue
    const type = m[1].toLowerCase()
    const callout = doc.createElement('div')
    callout.className = `callout callout-${calloutKind(type)}`
    const title = doc.createElement('div')
    title.className = 'callout-title'
    title.innerHTML = m[2] || esc(type[0].toUpperCase() + type.slice(1))
    p.innerHTML = p.innerHTML.slice(m[0].length)
    if (!p.innerHTML.trim()) p.remove()
    callout.append(title, ...bq.childNodes)
    bq.replaceWith(callout)
  }
}

/** Point images from the vault at their decrypted files, each as soon as it's ready. */
export function fillAttachments(root: HTMLElement) {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[data-attachment]'))
    fileUrl(img.dataset.attachment!)?.then(
      (url) => (img.src = url),
      () => img.classList.add('is-broken'),
    )
}

/** Obsidian's callout aliases, collapsed to the handful of colors we style. */
export function calloutKind(type: string) {
  const groups: Record<string, string[]> = {
    note: ['note', 'info', 'todo', 'abstract', 'summary', 'tldr'],
    tip: ['tip', 'hint', 'important', 'success', 'check', 'done'],
    question: ['question', 'help', 'faq'],
    warning: ['warning', 'caution', 'attention'],
    danger: ['danger', 'error', 'failure', 'fail', 'missing', 'bug'],
    quote: ['quote', 'cite', 'example'],
  }
  for (const [kind, names] of Object.entries(groups)) if (names.includes(type)) return kind
  return 'note'
}

export const displayName = (path: string) => (isNote(path) ? stem(path) : basename(path))
