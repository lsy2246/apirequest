import { loader } from "@guolao/vue-monaco-editor"
import * as monaco from "monaco-editor/esm/vs/editor/editor.api"
import "monaco-editor/esm/vs/editor/edcore.main"
import "monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution"
import * as ts from "monaco-editor/esm/vs/language/typescript/monaco.contribution"
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker"
import tsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker"

// Monaco publishes the contribution's types through the full editor entry.
export const typescript = ts as typeof import("monaco-editor").typescript
export { monaco }

self.MonacoEnvironment = {
  getWorker(_, label) {
    return label === "typescript" ? new tsWorker() : new editorWorker()
  },
}

loader.config({ monaco })
