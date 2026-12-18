// Obsidian's markdown additions, as @lezer/markdown extensions:
// [[wikilinks]], ![[embeds]], #tags, ==highlights== and YAML frontmatter.
import type { MarkdownConfig } from '@lezer/markdown'
import { Tag, tags as t } from '@lezer/highlight'

export const obsidianTags = {
  wikilink: Tag.define(),
  hashtag: Tag.define(),
  highlight: Tag.define(),
  frontmatter: Tag.define(),
}

const WikiLink: MarkdownConfig = {
  defineNodes: [
    { name: 'WikiLink', style: obsidianTags.wikilink },
    { name: 'Embed', style: obsidianTags.wikilink },
    { name: 'WikiMark', style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: 'WikiLink',
      before: 'Link',
      parse(cx, next, pos) {
        const embed = next === 33 /* ! */
        const open = embed ? pos + 1 : pos
        if (cx.char(open) !== 91 || cx.char(open + 1) !== 91) return -1
        const start = open + 2
        for (let i = start; i < cx.end - 1; i++) {
          const c = cx.char(i)
          if (c === 10 || (c === 91 && cx.char(i + 1) === 91)) return -1
          if (c === 93 && cx.char(i + 1) === 93) {
            if (i === start) return -1
            return cx.addElement(cx.elt(embed ? 'Embed' : 'WikiLink', pos, i + 2, [cx.elt('WikiMark', pos, start), cx.elt('WikiMark', i, i + 2)]))
          }
        }
        return -1
      },
    },
  ],
}

const HashTag: MarkdownConfig = {
  defineNodes: [{ name: 'HashTag', style: obsidianTags.hashtag }],
  parseInline: [
    {
      name: 'HashTag',
      parse(cx, next, pos) {
        if (next !== 35 /* # */) return -1
        if (pos > cx.offset && !/[\s(\[]/.test(cx.slice(pos - 1, pos))) return -1
        const m = /^[\p{L}\p{N}_\-/]+/u.exec(cx.slice(pos + 1, Math.min(cx.end, pos + 200)))
        if (!m || /^\d+$/.test(m[0])) return -1
        return cx.addElement(cx.elt('HashTag', pos, pos + 1 + m[0].length))
      },
    },
  ],
}

const HighlightDelim = { resolve: 'Highlight', mark: 'HighlightMark' }

const Highlight: MarkdownConfig = {
  defineNodes: [
    { name: 'Highlight', style: obsidianTags.highlight },
    { name: 'HighlightMark', style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: 'Highlight',
      parse(cx, next, pos) {
        if (next !== 61 /* = */ || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1
        const before = cx.slice(pos - 1, pos)
        const after = cx.slice(pos + 2, pos + 3)
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, !/\s|^$/.test(after), !/\s|^$/.test(before))
      },
      after: 'Emphasis',
    },
  ],
}

/** `---` on the very first line opens YAML frontmatter, closed by `---` or `...`. */
const Frontmatter: MarkdownConfig = {
  defineNodes: [{ name: 'Frontmatter', block: true, style: obsidianTags.frontmatter }],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'LinkReference',
      parse(cx, line) {
        if (cx.lineStart !== 0 || line.text.trimEnd() !== '---') return false
        const from = cx.lineStart
        while (cx.nextLine()) {
          if (/^(---|\.\.\.)\s*$/.test(line.text)) {
            cx.nextLine()
            break
          }
        }
        cx.addElement(cx.elt('Frontmatter', from, cx.prevLineEnd()))
        return true
      },
    },
  ],
}

export const obsidianMarkdown = [WikiLink, HashTag, Highlight, Frontmatter]
