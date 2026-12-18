// What the editor needs from the rest of the app, filled in at startup. Keeps
// the editor modules free of imports from the UI and action layers.
import type { EditorView } from '@codemirror/view'

export const editorHooks = {
  /** Follow a [[link]] (target may include #heading). */
  openLink: (_target: string, _view: EditorView | null, _newTab: boolean) => {},
  searchTag: (_tag: string) => {},
  upload: (_files: File[], _view: EditorView) => {},
  /** The user typed in this view. */
  changed: (_view: EditorView) => {},
  /** Current text of a note, including unsaved edits. */
  noteText: (_path: string): string => '',
  /** The path shown in a view, if any. */
  pathOf: (_view: EditorView): string | undefined => undefined,
}
