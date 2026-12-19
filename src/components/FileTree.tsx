import { computed } from '@preact/signals'
import { useState } from 'preact/hooks'
import { createFolder, createNote, deletePath, renamePath, uploadFiles } from '../actions'
import { openPath, activePath } from '../layout'
import { linkText } from '../links'
import { allFolders, expanded, files, leftOpen, mobile, modal, vaultRev, closeModal } from '../store'
import { BAD_NAME_CHARS, basename, dirname, isImage, isNote, join, stem, within } from '../util'
import { openMenu, type MenuItem } from './ContextMenu'
import { Icon } from './Icon'
import { confirm, Picker, prompt } from './Modal'
import { showHistory } from './History'

type Node = { name: string; path: string; folder: boolean; children: Node[] }
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

const tree = computed(() => {
  vaultRev.value
  const root: Node = { name: '', path: '', folder: true, children: [] }
  const byPath = new Map<string, Node>([['', root]])
  const folderNode = (p: string): Node => {
    let n = byPath.get(p)
    if (!n) {
      n = { name: basename(p), path: p, folder: true, children: [] }
      byPath.set(p, n)
      folderNode(dirname(p)).children.push(n)
    }
    return n
  }
  for (const d of allFolders.value) folderNode(d)
  for (const p of files.keys()) folderNode(dirname(p)).children.push({ name: basename(p), path: p, folder: false, children: [] })
  const sort = (n: Node) => {
    n.children.sort((a, b) => Number(b.folder) - Number(a.folder) || collator.compare(a.name, b.name))
    n.children.forEach(sort)
  }
  sort(root)
  return root
})

// ── actions on a tree item ───────────────────────────────────────────────────

export async function promptRename(path: string) {
  const note = isNote(path)
  const current = note ? stem(path) : basename(path)
  const name = await prompt({ title: 'Rename', value: current, ok: 'Rename', selectStem: !note })
  if (!name || name === current) return
  if (BAD_NAME_CHARS.test(name)) return void (await confirm({ title: 'Invalid name', message: 'Names can’t contain any of: \\ / : * ? " < > | # ^ [ ]', ok: 'OK' }))
  await renamePath(path, join(dirname(path), note ? name + '.md' : name))
}

export async function promptDelete(path: string) {
  const folder = !files.has(path)
  const ok = await confirm({
    title: `Delete ${folder ? 'folder' : isNote(path) ? 'note' : 'file'}?`,
    message: (
      <>
        <b>{isNote(path) ? stem(path) : basename(path)}</b>
        {folder ? ' and everything in it' : ''} will be deleted. You can restore {folder ? 'them' : 'it'} from Settings → Recently deleted.
      </>
    ),
    ok: 'Delete',
    danger: true,
  })
  if (ok) await deletePath(path)
}

export async function promptNewFolder(parent: string) {
  const name = await prompt({ title: parent ? `New folder in ${parent}` : 'New folder', placeholder: 'Folder name', ok: 'Create' })
  if (name) await createFolder(join(parent, name))
}

export function pickMoveTarget(path: string) {
  const folders = ['', ...[...allFolders.value].filter((d) => !within(d, path)).sort(collator.compare)]
  modal.value = (
    <Picker
      placeholder={`Move "${basename(path)}" to…`}
      items={folders.map((d) => ({ key: d || '/', label: d || '/', icon: <Icon name="files" size={16} /> }))}
      onPick={(item) => {
        closeModal()
        const dest = item.key === '/' ? '' : item.key
        if (dest !== dirname(path)) renamePath(path, join(dest, basename(path)))
      }}
    />
  )
}

function menuFor(node: Node): MenuItem[] {
  if (node.folder)
    return [
      { label: 'New note', icon: 'file-plus', run: () => createNote({ folder: node.path }) },
      { label: 'New folder', icon: 'folder-plus', run: () => promptNewFolder(node.path) },
      'sep',
      { label: 'Rename', icon: 'pencil', run: () => promptRename(node.path) },
      { label: 'Move to…', icon: 'files', run: () => pickMoveTarget(node.path) },
      { label: 'Delete', icon: 'trash', danger: true, run: () => promptDelete(node.path) },
    ]
  return [
    { label: 'Open in new tab', icon: 'plus', run: () => openPath(node.path, { newTab: true }) },
    ...(!mobile.value ? [{ label: 'Open to the right', icon: 'split', run: () => openPath(node.path, { split: true }) }] : []),
    'sep',
    { label: 'Rename', icon: 'pencil', run: () => promptRename(node.path) },
    { label: 'Move to…', icon: 'files', run: () => pickMoveTarget(node.path) },
    ...(isNote(node.path) ? [{ label: 'Version history', icon: 'history', run: () => showHistory(node.path) }] : []),
    { label: 'Delete', icon: 'trash', danger: true, run: () => promptDelete(node.path) },
  ]
}

// ── drag and drop: move items, or upload files from the desktop ──────────────

const DRAG_TYPE = 'text/x-tungsten-path'

function useDrop(folder: string) {
  const [over, setOver] = useState(false)
  const accepts = (e: DragEvent) => !!e.dataTransfer && (e.dataTransfer.types.includes(DRAG_TYPE) || e.dataTransfer.types.includes('Files'))
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!accepts(e)) return
        e.preventDefault()
        e.stopPropagation()
        setOver(true)
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false)
        if (!accepts(e)) return
        e.preventDefault()
        e.stopPropagation()
        const src = e.dataTransfer!.getData(DRAG_TYPE)
        if (src) {
          if (dirname(src) !== folder && !within(folder, src)) renamePath(src, join(folder, basename(src)))
        } else if (e.dataTransfer!.files.length) uploadFiles([...e.dataTransfer!.files], null, folder)
      },
    },
  }
}

// ── rendering ────────────────────────────────────────────────────────────────

function Row({ node, depth }: { node: Node; depth: number }) {
  const open = expanded.value.includes(node.path)
  const active = activePath.value === node.path
  const drop = useDrop(node.folder ? node.path : dirname(node.path))
  const toggle = () => (expanded.value = open ? expanded.value.filter((p) => p !== node.path) : [...expanded.value, node.path])
  const ext = !node.folder && !isNote(node.path) ? node.name.slice(node.name.lastIndexOf('.') + 1) : ''
  return (
    <>
      <div
        class={'tree-row' + (active ? ' active' : '') + (drop.over && node.folder ? ' drop' : '')}
        style={{ paddingLeft: `${6 + depth * 14}px` }}
        draggable
        onDragStart={(e) => {
          e.dataTransfer!.setData(DRAG_TYPE, node.path)
          // Dropped into a note, it becomes a link.
          if (!node.folder) e.dataTransfer!.setData('text/plain', `${isImage(node.path) ? '!' : ''}[[${linkText(node.path)}]]`)
          e.dataTransfer!.effectAllowed = 'copyMove'
        }}
        {...drop.handlers}
        onClick={(e) => {
          if (node.folder) return toggle()
          openPath(node.path, { newTab: e.ctrlKey || e.metaKey })
          if (mobile.value) leftOpen.value = false
        }}
        onAuxClick={(e) => e.button === 1 && !node.folder && openPath(node.path, { newTab: true })}
        onContextMenu={(e) => openMenu(e, menuFor(node))}
        title={node.path}
      >
        {node.folder ? <Icon name={open ? 'chevron-down' : 'chevron'} size={14} class="tree-caret" /> : <span class="tree-caret" />}
        <span class="tree-name">{node.folder || ext ? node.name.replace(ext ? '.' + ext : '', '') : stem(node.name)}</span>
        {ext && <span class="tree-ext">{ext}</span>}
        <button class="tree-more" title="More" onClick={(e) => openMenu(e, menuFor(node))}>
          <Icon name="more" size={16} />
        </button>
      </div>
      {node.folder && open && node.children.map((c) => <Row key={c.path} node={c} depth={depth + 1} />)}
    </>
  )
}

export function FileTree() {
  const root = tree.value
  const drop = useDrop('')
  return (
    <div class={'tree' + (drop.over ? ' drop' : '')} {...drop.handlers} onContextMenu={(e) => e.target === e.currentTarget && openMenu(e, menuFor(root))}>
      {root.children.map((c) => (
        <Row key={c.path} node={c} depth={0} />
      ))}
      {!root.children.length && <div class="empty-hint">No notes yet. Press Alt+N to make one.</div>}
    </div>
  )
}
