import { readFile } from "node:fs/promises"
import type { Plugin, Rollup } from "vite"

type ChunkGraph = Parameters<Rollup.GetManualChunk>[1]

// Keep static dependencies before their importers. Splitting Monaco by
// directory instead creates cycles between the model, view and contributions.
// The budgets count source characters, before minification and tree shaking.
function editorAndConverterChunks({ getModuleInfo, getModuleIds }: ChunkGraph) {
  const groups = new Map<string, string>()
  const seen = new Set<string>()

  function split(entry: string, path: string, name: string, budget: number) {
    let part = 1
    let size = 0
    function collect(file: string) {
      if (!file.includes(path) || seen.has(file)) return
      seen.add(file)
      const info = getModuleInfo(file)
      if (!info || info.isIncluded === false) return
      info.importedIds.forEach(collect)
      const length = info.code?.length ?? 0
      if (size && size + length > budget) {
        part++
        size = 0
      }
      groups.set(file, name + "-" + part)
      size += length
    }
    getModuleInfo(entry)?.importedIds.forEach(collect)
  }

  for (const id of getModuleIds()) {
    if (id.endsWith("/src/components/monaco-setup.ts")) {
      split(id, "/monaco-editor/esm/vs/", "monaco", 850_000)
    } else if (id.endsWith("/src/helpers/utils/json-to-language.ts")) {
      split(id, "/quicktype-core/dist/", "quicktype", 625_000)
    }
  }
  return groups
}

const vendors: Record<string, string[]> = {
  polyfills: ["process", "buffer", "events", "string_decoder"],
  vue: [
    "@vue",
    "vue",
    "vue-router",
    "@intlify",
    "vue-i18n",
    "@unhead",
    "unhead",
    "hookable",
  ],
  ui: [
    "@hoppscotch/ui",
    "@vueuse",
    "vue-tippy",
    "tippy.js",
    "splitpanes",
    "dioc",
  ],
  transport: [
    "axios",
    "@tauri-apps",
    "qs",
    "aws4fetch",
    "@urql",
    "wonka",
    "graphql-ws",
    "@0no-co",
  ],
  utilities: [
    "lodash-es",
    "zod",
    "rxjs",
    "fp-ts",
    "superjson",
    "js-yaml",
    "minisearch",
    "jsonc-parser",
  ],
  conversion: ["lodash", "yaml", "pako", "urijs"],
}
const vendorChunks = new Map(
  Object.entries(vendors).flatMap(([chunk, packages]) =>
    packages.map((pkg) => [pkg, chunk] as const)
  )
)

export function workbenchChunks(): Rollup.GetManualChunk {
  let groups: Map<string, string> | undefined
  return (id, graph) => {
    groups ??= editorAndConverterChunks(graph)
    // Shared helpers and polyfills must stay outside the lazy chunks.
    // Otherwise the app entry would download Monaco and quicktype on startup.
    if (
      id === "\0vite/preload-helper.js" ||
      id === "\0commonjsHelpers.js" ||
      id.includes("__vite-browser-external")
    )
      return "helpers"
    if (groups.has(id)) return groups.get(id)
    if (
      id.includes("/apirequest-common/locales/") &&
      /\/(cn|en)\.json$/.test(id)
    )
      return "messages"
    if (id.includes("/apirequest-data/dist/")) return "request-data"
    if (
      id.includes("/apirequest-kernel/dist/") ||
      id.includes("/apirequest-js-sandbox/dist/scripting-")
    )
      return "request-runtime"
    if (id.includes("/helpers/backend/graphql.ts")) return "backend-documents"
    const dependency = id.split("/node_modules/").pop()!
    if (dependency === id) return
    const [pkg, subpath] = dependency.split("/")
    if (["@codemirror", "@lezer"].includes(pkg)) {
      if (/^@codemirror\/(view|state)\//.test(dependency))
        return "codemirror-view"
      if (/^@codemirror\/(lang-|legacy-modes)/.test(dependency)) return
      return "codemirror"
    }
    return vendorChunks.get(pkg) ?? vendorChunks.get(pkg + "/" + subpath)
  }
}

// The packaged runtimes embed base64 WASM. Emit the original bytes only in
// the final client build, so the Node and CLI loaders keep working unchanged.
export function workbenchWasmAssets(): Plugin {
  return {
    name: "workbench-wasm-assets",
    enforce: "pre",
    apply: "build",
    async load(id) {
      // QuickJS embeds the same bytes in its location and fallback URL.
      if (/\/apirequest-js-sandbox\/dist\/cage-[^/]+\.js$/.test(id)) {
        const code = await readFile(id, "utf8")
        const dataUrl = /"data:application\/wasm;base64,([A-Za-z0-9+/=]+)"/g
        const binaries = new Set(
          [...code.matchAll(dataUrl)].map((match) => match[1])
        )
        if (binaries.size !== 1)
          this.error("Unexpected QuickJS WASM distribution")
        const source = Buffer.from([...binaries][0], "base64")
        const ref = this.emitFile({
          type: "asset",
          name: "quickjs.wasm",
          source,
        })
        return code.replace(dataUrl, "import.meta.ROLLUP_FILE_URL_" + ref)
      }
      if (
        !id.endsWith("/jq-wasm/dist/index.js") &&
        !id.endsWith("/jq-wasm/dist/build/jq.js")
      )
        return
      const code = await readFile(id, "utf8")
      if (id.endsWith("/jq-wasm/dist/index.js")) {
        // A failed network request must not poison the cached instance.
        const init = "instancePromise = (0, jq_js_1.default)()"
        if (!code.includes(init)) this.error("Unexpected jq-wasm initializer")
        return code.replace(
          init,
          init + ".catch(error => { instancePromise = null; throw error })"
        )
      }
      const binary =
        /function findWasmBinary\(\)\s*\{\s*return base64Decode\("([A-Za-z0-9+/=]+)"\);?\s*\}/.exec(
          code
        )
      if (!binary)
        this.error(
          "jq-wasm format changed. Check the binary loader before upgrading."
        )
      const source = Buffer.from(binary[1], "base64")
      const ref = this.emitFile({ type: "asset", name: "jq.wasm", source })
      return code.replace(
        binary[0],
        `
        const response = await fetch(import.meta.ROLLUP_FILE_URL_${ref});
        if (!response.ok) throw new Error("jq.wasm HTTP " + response.status);
        const bytes = new Uint8Array(await response.arrayBuffer());
        function findWasmBinary() { return bytes; }
      `
      )
    },
  }
}
