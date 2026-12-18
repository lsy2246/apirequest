// Assemble the workspace packages in a fresh LAN release. Node resolves imports
// relative to a symlink's real target, so the runner must travel with data.
import { cpSync, mkdirSync, realpathSync, statSync } from "node:fs"
import { join } from "node:path"

if (!process.argv[2]) throw new Error("Usage: node scripts/stage-workbench-runtime.mjs <staged-backend>")
const backend = realpathSync(process.argv[2])
const dist = join(backend, "dist")
if (realpathSync(dist) !== dist || !statSync(join(dist, "src/main.js")).isFile())
  throw new Error("Expected a staged backend build")
const modules = join(dist, "node_modules")
mkdirSync(modules, { recursive: true })
if (realpathSync(modules) !== modules) throw new Error("Refusing to write into a linked node_modules")
const scope = join(modules, "@apirequest")
mkdirSync(scope) // Never merge with a previous release or follow old package links.
for (const name of ["data", "runner", "js-sandbox"]) {
  const from = new URL(`../packages/apirequest-${name}/`, import.meta.url)
  const to = join(scope, name)
  mkdirSync(to)
  cpSync(new URL("package.json", from), join(to, "package.json"))
  cpSync(new URL("dist/", from), join(to, "dist"), {
    recursive: true,
    filter: (path) => !path.endsWith(".map") && !path.endsWith(".ts"),
  })
}
mkdirSync(join(backend, "scripts"), { recursive: true })
cpSync(new URL("check-workbench-runtime.mjs", import.meta.url), join(backend, "scripts/check-workbench-runtime.mjs"))
