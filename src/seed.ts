// A few starter notes for a brand-new account, encrypted and saved by the
// client right after sign-up (the server can't write notes; it can't read them).
export const seedNotes: Record<string, string> = {
  'Welcome.md': `Your notes are end-to-end encrypted. They're encrypted on this device before they're sent, so the server stores only ciphertext: not even its admin can read them, or see their names.

## Getting around
- **Ctrl+O** jumps to any note, **Ctrl+P** runs any command
- **Ctrl+Shift+F** searches every note, **Ctrl+G** opens the graph
- **Alt+D** opens today's daily note, **Alt+N** makes a new note
- Type \`[[\` to link a note. Links to notes that don't exist yet show faded; click one to create it.

See [[Markdown cheatsheet]] for everything the editor renders, and the backlinks panel on the right to see what links here.

## Try it
- [ ] Open the graph view
- [ ] Paste an image into a note
- [ ] Bring in an existing vault: **Settings → Import a folder**
- [x] Install the app from your browser's menu, so it works offline (read-only)

> [!warning] Keep your recovery key
> Nobody can reset your password for you. If you forget it, the recovery key you were shown at sign-up is the only way back in.

> [!tip] History
> Every note keeps snapshots as you edit. Open the clock icon above a note to view or restore one. Deleted notes can be restored from **Settings → Recently deleted**.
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
