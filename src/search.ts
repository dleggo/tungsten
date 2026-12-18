// Full-text search over the in-memory vault. Every term (or "quoted phrase")
// must appear in a note's name or text; names weigh more than body hits.
import { files } from './store'
import { isNote, stem } from './util'

export type SearchHit = { line: number; text: string; ranges: [number, number][] }
export type SearchResult = { path: string; score: number; nameHit: boolean; hits: SearchHit[]; total: number }

export function parseQuery(q: string) {
  const terms: string[] = []
  for (const m of q.toLowerCase().matchAll(/"([^"]+)"|(\S+)/g)) terms.push(m[1] ?? m[2])
  return terms.filter(Boolean)
}

export function search(query: string, limit = 200): SearchResult[] {
  const terms = parseQuery(query)
  if (!terms.length) return []
  const results: SearchResult[] = []
  for (const f of files.values()) {
    if (!isNote(f.path) || f.content == null) continue
    const name = stem(f.path).toLowerCase()
    const body = f.content.toLowerCase()
    if (!terms.every((t) => name.includes(t) || body.includes(t))) continue
    const hits: SearchHit[] = []
    let total = 0
    const lines = f.content.split('\n')
    const lower = body.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const ranges: [number, number][] = []
      for (const t of terms) for (let at = lower[i].indexOf(t); at >= 0; at = lower[i].indexOf(t, at + t.length)) ranges.push([at, at + t.length])
      if (!ranges.length) continue
      total += ranges.length
      if (hits.length < 5) hits.push({ line: i, text: lines[i], ranges: ranges.sort((a, b) => a[0] - b[0]) })
    }
    const nameHit = terms.some((t) => name.includes(t))
    results.push({ path: f.path, score: (nameHit ? 50 : 0) + Math.min(total, 40), nameHit, hits, total })
  }
  return results.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit)
}

/** A window of text around the first match, so long lines stay readable. */
export function snippet(hit: SearchHit, width = 120) {
  const first = hit.ranges[0]?.[0] ?? 0
  const start = Math.max(0, Math.min(first - 30, hit.text.length - width))
  const end = Math.min(hit.text.length, start + width)
  return {
    text: (start > 0 ? '…' : '') + hit.text.slice(start, end) + (end < hit.text.length ? '…' : ''),
    ranges: hit.ranges
      .filter(([a, b]) => b > start && a < end)
      .map(([a, b]) => [Math.max(a, start) - start + (start > 0 ? 1 : 0), Math.min(b, end) - start + (start > 0 ? 1 : 0)] as [number, number]),
  }
}
