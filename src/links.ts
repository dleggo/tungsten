// Link resolution and the vault-wide link index, following Obsidian's rules:
// [[Name]] matches a note by file name anywhere in the vault (closest wins),
// [[folder/Name]] by path, and [[Name#Heading|Alias]] adds a heading and display text.
import { computed } from '@preact/signals'
import { files, vaultRev } from './store'
import { basename, dirname, isNote, stem } from './util'

export type Link = {
  target: string // as written, without #heading or |alias
  subpath: string // "#Heading" or "^block", or ""
  alias: string
  path: string | null // resolved file, or null if it doesn't exist
  embed: boolean
  from: number // offset in the source text
  to: number
  line: number // 0-based line number
}

export function splitLink(inner: string) {
  const bar = inner.indexOf('|')
  const alias = bar >= 0 ? inner.slice(bar + 1).trim() : ''
  const ref = bar >= 0 ? inner.slice(0, bar) : inner
  const hash = ref.search(/[#^]/)
  return {
    target: (hash >= 0 ? ref.slice(0, hash) : ref).trim(),
    subpath: hash >= 0 ? ref.slice(hash).trim() : '',
    alias,
  }
}

// ── name lookup, rebuilt whenever the set of files changes ───────────────────

let names = new Map<string, string[]>() // lowercase note name or file name -> paths
let paths = new Map<string, string>() // lowercase path -> path
let namesRev = -1

function lookups() {
  if (namesRev === vaultRev.peek()) return
  names = new Map()
  paths = new Map()
  for (const p of files.keys()) {
    paths.set(p.toLowerCase(), p)
    const keys = isNote(p) ? [stem(p).toLowerCase(), basename(p).toLowerCase()] : [basename(p).toLowerCase()]
    for (const k of keys) {
      const list = names.get(k)
      if (list) list.push(p)
      else names.set(k, [p])
    }
  }
  namesRev = vaultRev.peek()
}

/** Resolve a link target to a vault path, or null. `from` breaks ties between same-named files. */
export function resolve(target: string, from?: string): string | null {
  lookups()
  let t = target.trim().replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!t) return from ?? null
  try {
    t = decodeURI(t)
  } catch {}
  const lc = t.toLowerCase()
  const exact = paths.get(lc) ?? paths.get(lc + '.md')
  if (exact) return exact
  // Relative to the linking note, as markdown links usually are.
  if (from) {
    const rel = (dirname(from) ? dirname(from) + '/' : '') + lc
    const hit = paths.get(rel) ?? paths.get(rel + '.md')
    if (hit) return hit
  }
  let candidates: string[]
  if (lc.includes('/')) {
    candidates = [...paths.values()].filter((p) => {
      const pl = p.toLowerCase()
      return pl.endsWith('/' + lc) || pl.endsWith('/' + lc + '.md')
    })
  } else candidates = names.get(lc) ?? []
  if (candidates.length <= 1) return candidates[0] ?? null
  const dir = from ? dirname(from) : ''
  return [...candidates].sort((a, b) => Number(dirname(b) === dir) - Number(dirname(a) === dir) || a.length - b.length)[0]
}

/** How to write a link to `path` from anywhere: the bare name if that's unambiguous. */
export function linkText(path: string) {
  lookups()
  const name = isNote(path) ? stem(path) : basename(path)
  return (names.get(name.toLowerCase())?.length ?? 0) > 1 ? path.replace(/\.md$/i, '') : name
}

// ── parsing ──────────────────────────────────────────────────────────────────

/** Blank out code (fenced blocks and inline spans) so links inside it are ignored. Offsets are kept. */
export function maskCode(text: string) {
  const lines = text.split('\n')
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = null
      lines[i] = ' '.repeat(line.length)
    } else if (m) {
      fence = m[1]
      lines[i] = ' '.repeat(line.length)
    } else if (line.includes('`')) {
      lines[i] = line.replace(/(`+)[^`].*?\1/g, (s) => ' '.repeat(s.length))
    }
  }
  return lines.join('\n')
}

const WIKI = /(!?)\[\[([^\[\]\n]+?)\]\]/g
const MDLINK = /(!?)\[([^\]\n]*)\]\(([^()\s]+(?:\([^()\s]*\))?[^()\s]*)\)/g

const parsed = new Map<string, { hash: string; links: Link[] }>()

/** Links in a file, parsed once per version and re-resolved against the current vault. */
function linksOf(path: string, hash: string, content: string) {
  let hit = parsed.get(path)
  if (!hit || hit.hash !== hash) parsed.set(path, (hit = { hash, links: parseLinks(content, path) }))
  for (const l of hit.links) l.path = l.target ? resolve(l.target, path) : null
  return hit.links
}

export function parseLinks(content: string, from: string): Link[] {
  const text = maskCode(content)
  const lineStarts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1)
  const lineOf = (pos: number) => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid] <= pos) lo = mid
      else hi = mid - 1
    }
    return lo
  }
  const out: Link[] = []
  for (const m of text.matchAll(WIKI)) {
    const { target, subpath, alias } = splitLink(m[2])
    out.push({ target, subpath, alias, path: resolve(target, from), embed: !!m[1], from: m.index, to: m.index + m[0].length, line: lineOf(m.index) })
  }
  for (const m of text.matchAll(MDLINK)) {
    const url = m[3]
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('#')) continue
    const hash = url.indexOf('#')
    const target = hash >= 0 ? url.slice(0, hash) : url
    out.push({ target, subpath: hash >= 0 ? url.slice(hash) : '', alias: m[2], path: resolve(target, from), embed: !!m[1], from: m.index, to: m.index + m[0].length, line: lineOf(m.index) })
  }
  return out
}

export type Heading = { level: number; text: string; line: number }

export function headingsOf(content: string): Heading[] {
  const out: Heading[] = []
  maskCode(content)
    .split('\n')
    .forEach((line, i) => {
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
      if (m) out.push({ level: m[1].length, text: m[2], line: i })
    })
  return out
}

const normHeading = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The text under one heading (up to the next heading of the same or higher level). */
export function section(content: string, heading: string) {
  const lines = content.split('\n')
  const hs = headingsOf(content)
  const i = hs.findIndex((h) => normHeading(h.text) === normHeading(heading))
  if (i < 0) return null
  const end = hs.slice(i + 1).find((h) => h.level <= hs[i].level)
  return lines.slice(hs[i].line, end ? end.line : lines.length).join('\n')
}

/** 0-based line of a heading in a note, for jumping to [[Note#Heading]]. */
export function headingLine(content: string, heading: string) {
  return headingsOf(content).find((h) => normHeading(h.text) === normHeading(heading))?.line ?? null
}

// ── the index ────────────────────────────────────────────────────────────────

export type Backlink = { source: string; link: Link }

export const linkIndex = computed(() => {
  vaultRev.value
  const outgoing = new Map<string, Link[]>()
  const incoming = new Map<string, Backlink[]>()
  for (const p of parsed.keys()) if (!files.has(p)) parsed.delete(p)
  for (const f of files.values()) {
    if (!isNote(f.path) || f.content == null) continue
    const links = linksOf(f.path, f.hash, f.content)
    outgoing.set(f.path, links)
    for (const link of links) {
      if (!link.path || link.path === f.path) continue
      const list = incoming.get(link.path)
      if (list) list.push({ source: f.path, link })
      else incoming.set(link.path, [{ source: f.path, link }])
    }
  }
  return { outgoing, incoming }
})
