import { onScopeDispose } from "vue"

export type WorkbenchUpdateIntent =
  | {
      kind: "mock"
      serverID: string
      scopeID?: string
      panel: "collection" | "edit" | "logs" | "settings"
      ruleID?: string
    }
  | { kind: "case"; requestID: string; caseID: string }

type WorkbenchUpdate = {
  from: string
  to: string
  path: string
  intent?: WorkbenchUpdateIntent
}

const STORAGE_KEY = "apirequest.workbench-update"
const blockers = new Set<() => boolean>()
let versionRequest: Promise<string | undefined> | undefined
let versionReadAt = -Infinity
let lastVersion: string | undefined
let changingVersion = false
let protectWorkspace: { blocked: () => boolean; flush: () => Promise<boolean> } | undefined

export function currentWorkbenchBuild() {
  return document.querySelector<HTMLMetaElement>('meta[name="apirequest-build"]')?.content
}

export function useWorkbenchUpdateBlocker(blocked: () => boolean) {
  blockers.add(blocked)
  onScopeDispose(() => blockers.delete(blocked))
}

export function configureWorkbenchUpdate(protection: NonNullable<typeof protectWorkspace>) {
  protectWorkspace = protection
}

function updateBlocked() {
  return (
    protectWorkspace?.blocked() ||
    [...blockers].some((blocked) => blocked()) ||
    [...document.querySelectorAll('[role="dialog"], dialog[open]')].some(
      (dialog) => dialog.getClientRects().length > 0
    )
  )
}

function readUpdate(): WorkbenchUpdate | undefined {
  const value = sessionStorage.getItem(STORAGE_KEY)
  return value ? JSON.parse(value) : undefined
}

export function takeWorkbenchUpdateIntent<K extends WorkbenchUpdateIntent["kind"]>(
  kind: K,
  matches: (intent: Extract<WorkbenchUpdateIntent, { kind: K }>) => boolean = () => true
) {
  try {
    const build = currentWorkbenchBuild()
    const update = readUpdate()
    const intent = update?.intent as Extract<WorkbenchUpdateIntent, { kind: K }> | undefined
    if (!build || !update || update.from === build || update.path !== currentWorkbenchPath() ||
      intent?.kind !== kind || !matches(intent)) return
    sessionStorage.removeItem(STORAGE_KEY)
    return intent
  } catch {
    // A blocked session store also prevents resuming an action after a reload.
  }
}

export function currentWorkbenchPath() {
  return location.pathname + location.search + location.hash
}

export function checkWorkbenchVersion(force = false) {
  if (!currentWorkbenchBuild()) return Promise.resolve(undefined)
  if (versionRequest) return versionRequest
  if (!force && performance.now() - versionReadAt < 1_000)
    return Promise.resolve(lastVersion)

  versionRequest = fetch("/frontend-version.json", {
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(1_200),
  })
    .then(async (response) => {
      if (!response.ok) return
      const { entry } = await response.json()
      if (typeof entry === "string" && /^\/assets\/index-[\w-]+\.js$/.test(entry))
        return entry
    })
    .catch(() => undefined)
    .then((version) => {
      versionReadAt = performance.now()
      lastVersion = version
      return version
    })
    .finally(() => { versionRequest = undefined })
  return versionRequest
}

export async function updateWorkbenchBeforeOpening(
  path: string,
  intent?: WorkbenchUpdateIntent,
  options: { force?: boolean; stillRequested?: () => boolean } = {}
): Promise<"current" | "blocked" | "updating"> {
  const from = currentWorkbenchBuild()
  if (!from || !protectWorkspace) return "current"
  const to = await checkWorkbenchVersion(options.force)
  if (options.stillRequested && !options.stillRequested()) return "current"
  if (changingVersion) return "updating"
  if (!to || from === to) return "current"
  if (updateBlocked()) return "blocked"

  const target = new URL(path, location.origin)
  if (target.origin !== location.origin) return "current"

  changingVersion = true
  let startedReload = false
  try {
    // If a navigation served the same bundle, another automatic reload would loop.
    const previous = readUpdate()
    if (previous?.from === from && previous.to === to) return "current"
    const saved = await protectWorkspace.flush()
    if (!saved || updateBlocked()) return "blocked"
    if (options.stillRequested && !options.stillRequested()) return "current"
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ from, to, path, intent }))
    if (path === currentWorkbenchPath()) location.replace(target.href)
    else location.assign(target.href)
    startedReload = true
    return "updating"
  } catch {
    return "blocked"
  } finally {
    if (!startedReload) changingVersion = false
  }
}
