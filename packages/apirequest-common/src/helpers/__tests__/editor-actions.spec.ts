import { expect, it, vi } from "vitest"
import {
  invokeAction,
  registerCodeMirrorView,
  unregisterCodeMirrorView,
} from "../actions"

it("forwards editor shortcuts only to the focused, registered editor", () => {
  const editor = document.createElement("div")
  editor.className = "cm-editor"
  const content = editor.appendChild(document.createElement("div"))
  content.tabIndex = 0
  document.body.appendChild(editor)
  const commands = { undo: vi.fn(), redo: vi.fn(), toggleComment: vi.fn() }
  const invokeShortcuts = () => {
    invokeAction("editor.undo")
    invokeAction("editor.redo")
    invokeAction("editor.comment-toggle")
  }

  try {
    registerCodeMirrorView(editor, commands)
    invokeShortcuts()
    content.focus()
    invokeShortcuts()
    unregisterCodeMirrorView(editor)
    invokeShortcuts()
    for (const command of Object.values(commands)) {
      expect(command).toHaveBeenCalledTimes(1)
    }
  } finally {
    editor.remove()
  }
})
