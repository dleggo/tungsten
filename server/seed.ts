// A few starter notes for a brand-new, empty vault. Never touches a vault that
// already has files in it.
import fsp from 'node:fs/promises'
import path from 'node:path'

const notes: Record<string, string> = {
  'Welcome.md': `Your notes are plain markdown files in a folder on the server, so they stay readable by any editor, including Obsidian.

## Getting around
- **Ctrl+O** jumps to any note, **Ctrl+P** runs any command
- **Ctrl+Shift+F** searches every note, **Ctrl+G** opens the graph
- **Alt+D** opens today's daily note, **Alt+N** makes a new note
- Type \`[[\` to link a note. Links to notes that don't exist yet show faded; click one to create it.

See [[Markdown cheatsheet]] for everything the editor renders, and the backlinks panel on the right to see what links here.

## Try it
- [ ] Open the graph view
- [ ] Paste an image into a note
- [x] Install the app from your browser's menu, so it works offline (read-only)

> [!tip] History
> Every note keeps snapshots as you edit. Open the clock icon above a note to view or restore one.
`,
  'Markdown cheatsheet.md': `Back to [[Welcome]].

**Bold**, *italic*, ~~struck~~, ==highlighted==, \`inline code\`, and a #tag.

[[Welcome|Links can have an alias]] and can point at a heading: [[Welcome#Try it]].

> A plain quote.

> [!note] Callouts
> Start a quote with \`[!note]\`, \`[!tip]\`, \`[!warning]\` or \`[!danger]\`.

| Syntax | Result |
| --- | --- |
| \`[[Note]]\` | a link |
| \`![[Note]]\` | the note shown inline |
| \`![[image.png]]\` | an image |

\`\`\`js
const greet = (name) => \`Hello, \${name}!\`
\`\`\`

---

Embedding a note shows it inline:

![[Welcome#Getting around]]
`,
  'Templates/Daily.md': `# {{date:dddd, MMMM D, YYYY}}

## Tasks
- [ ] Plan the day

## Notes
`,
}

export async function seedVault(root: string) {
  for (const [rel, content] of Object.entries(notes)) {
    const file = path.join(root, rel)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, content)
  }
}
