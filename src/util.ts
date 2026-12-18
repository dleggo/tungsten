// Small pure helpers: paths, dates, templates, fuzzy matching, line diffs.

export const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)
export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
export const stem = (p: string) => basename(p).replace(/\.md$/i, '')
export const join = (...parts: string[]) => parts.filter(Boolean).join('/').replace(/\/+/g, '/')
export const isNote = (p: string) => /\.md$/i.test(p)
export const isImage = (p: string) => /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/i.test(p)
export const within = (p: string, folder: string) => p === folder || p.startsWith(folder + '/')
export const extOf = (p: string) => (basename(p).includes('.') ? basename(p).slice(basename(p).lastIndexOf('.')).toLowerCase() : '')

/** Characters Obsidian won't allow in a note name (they break links). */
export const BAD_NAME_CHARS = /[\\/:*?"<>|#^\[\]]/

// ── dates ────────────────────────────────────────────────────────────────────

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const pad = (n: number, w = 2) => String(n).padStart(w, '0')
const ordinal = (n: number) => n + (['th', 'st', 'nd', 'rd'][n % 100 >> 3 ^ 1 && n % 10] || 'th')

/** Moment-style formatting for the tokens people actually use; [text] is literal. */
export function formatDate(d: Date, fmt: string) {
  return fmt.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|Do|D|dddd|ddd|HH|H|hh|h|mm|ss|A|a/g, (tok, lit) => {
    if (lit !== undefined) return lit
    const h12 = d.getHours() % 12 || 12
    switch (tok) {
      case 'YYYY': return String(d.getFullYear())
      case 'YY': return pad(d.getFullYear() % 100)
      case 'MMMM': return MONTHS[d.getMonth()]
      case 'MMM': return MONTHS[d.getMonth()].slice(0, 3)
      case 'MM': return pad(d.getMonth() + 1)
      case 'M': return String(d.getMonth() + 1)
      case 'DD': return pad(d.getDate())
      case 'Do': return ordinal(d.getDate())
      case 'D': return String(d.getDate())
      case 'dddd': return DAYS[d.getDay()]
      case 'ddd': return DAYS[d.getDay()].slice(0, 3)
      case 'HH': return pad(d.getHours())
      case 'H': return String(d.getHours())
      case 'hh': return pad(h12)
      case 'h': return String(h12)
      case 'mm': return pad(d.getMinutes())
      case 'ss': return pad(d.getSeconds())
      case 'A': return d.getHours() < 12 ? 'AM' : 'PM'
      case 'a': return d.getHours() < 12 ? 'am' : 'pm'
    }
    return tok
  })
}

/** Fill {{title}}, {{date}}, {{time}}, {{date:FORMAT}} and {{time:FORMAT}}. */
export function applyTemplate(text: string, title: string, now = new Date()) {
  return text.replace(/\{\{\s*(title|date|time)(?::([^}]+?))?\s*\}\}/gi, (_m, key: string, fmt?: string) => {
    key = key.toLowerCase()
    if (key === 'title') return title
    return formatDate(now, fmt ?? (key === 'date' ? 'YYYY-MM-DD' : 'HH:mm'))
  })
}

export function timeAgo(t: number) {
  const s = (Date.now() - t) / 1000
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`
  return new Date(t).toLocaleDateString()
}

// ── fuzzy matching ───────────────────────────────────────────────────────────

export type Match = { score: number; indices: number[] }

/** Substring matches win; otherwise an in-order subsequence, rewarding runs and word starts. */
export function fuzzy(query: string, text: string): Match | null {
  const q = query.toLowerCase().trim()
  const t = text.toLowerCase()
  if (!q) return { score: 0, indices: [] }
  const at = t.indexOf(q)
  if (at >= 0) {
    const wordStart = at === 0 || /[\s/_\-.]/.test(t[at - 1])
    return { score: 1000 + (wordStart ? 200 : 0) - at - t.length * 0.1, indices: Array.from(q, (_, i) => at + i) }
  }
  let score = 0
  let prev = -2
  let ti = 0
  const indices: number[] = []
  for (const ch of q) {
    if (ch === ' ') continue
    ti = t.indexOf(ch, ti)
    if (ti < 0) return null
    indices.push(ti)
    score += (ti === prev + 1 ? 15 : 0) + (ti === 0 || /[\s/_\-.]/.test(t[ti - 1]) ? 10 : 0) - Math.min(ti - prev - 1, 20) * 0.5
    prev = ti++
  }
  return { score: score - t.length * 0.1, indices }
}

// ── diffs ────────────────────────────────────────────────────────────────────

export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string }

/** Line diff by longest common subsequence; null when the inputs are too big to bother. */
export function diffLines(a: string, b: string): DiffLine[] | null {
  const A = a.split('\n')
  const B = b.split('\n')
  // Trim the common head and tail so the table only covers what changed.
  let head = 0
  while (head < A.length && head < B.length && A[head] === B[head]) head++
  let tail = 0
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++
  const a2 = A.slice(head, A.length - tail)
  const b2 = B.slice(head, B.length - tail)
  const n = a2.length
  const m = b2.length
  if (n * m > 4_000_000) return null
  const w = m + 1
  const L = new Uint32Array((n + 1) * w)
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i * w + j] = a2[i] === b2[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1])
  const out: DiffLine[] = A.slice(0, head).map((text) => ({ kind: 'same', text }))
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a2[i] === b2[j]) out.push({ kind: 'same', text: a2[i++] }), j++
    else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) out.push({ kind: 'del', text: a2[i++] })
    else out.push({ kind: 'add', text: b2[j++] })
  }
  while (i < n) out.push({ kind: 'del', text: a2[i++] })
  while (j < m) out.push({ kind: 'add', text: b2[j++] })
  for (const text of A.slice(A.length - tail)) out.push({ kind: 'same', text })
  return out
}

/** The smallest single replacement turning `a` into `b`, for gentle editor updates. */
export function minimalChange(a: string, b: string) {
  let from = 0
  const max = Math.min(a.length, b.length)
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from++
  let endA = a.length
  let endB = b.length
  while (endA > from && endB > from && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) endA--, endB--
  return { from, to: endA, insert: b.slice(from, endB) }
}

export const debounce = <A extends unknown[]>(fn: (...a: A) => void, ms: number) => {
  let t: ReturnType<typeof setTimeout> | undefined
  return (...a: A) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...a), ms)
  }
}

export const isMobile = () => matchMedia('(max-width: 760px)').matches
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
export const modKey = isMac ? '⌘' : 'Ctrl'
