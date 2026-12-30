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
let reloadStarted = false
let lastNotifiedVersion: string | undefined
let actionSequence = 0
let pendingWrites = 0
let sessionActions = 0
let pendingUpdate: (() => void) | undefined
let protectWorkspace: { blocked: () => boolean; notifyUpdate?: () => void; flush: () => Promise<boolean> } | undefined

export function currentWorkbenchBuild() {
  if (typeof document === "undefined") return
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
    sessionActions > 0 || pendingWrites > 0 ||
    protectWorkspace?.blocked() ||
    [...blockers].some((blocked) => blocked()) ||
    Array.from(document.querySelectorAll('[role="dialog"], dialog[open]')).some(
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
      if (typeof entry === "string" && /^\/assets\/index-[\w-]+\.js$/.test(entry)) return entry
    })
    .catch(() => undefined)
    .then((version) => {
      versionReadAt = performance.now()
      if (version) {
        lastVersion = version
        if (version !== currentWorkbenchBuild()) pendingUpdate?.()
      }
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
  if (changingVersion) return reloadStarted ? "updating" : "blocked"
  if (!to || from === to) return "current"
  if (updateBlocked()) return "blocked"

  const target = new URL(path, location.origin)
  if (target.origin !== location.origin) return "blocked"

  changingVersion = true
  try {
    // If a navigation served the same bundle, another automatic reload would loop.
    const previous = readUpdate()
    if (previous?.from === from && previous.to === to) return "blocked"
    // 保存期间即使新操作已经结束，也要等下次空闲再保存最新状态。
    const beforeSave = actionSequence
    const saved = await protectWorkspace.flush()
    if (!saved || beforeSave !== actionSequence || updateBlocked()) return "blocked"
    if (options.stillRequested && !options.stillRequested()) return "current"
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ from, to, path, intent }))
    if (path === currentWorkbenchPath()) location.replace(target.href)
    else location.assign(target.href)
    reloadStarted = true
    return "updating"
  } catch {
    return "blocked"
  } finally {
    if (!reloadStarted) changingVersion = false
  }
}

// 接口失败可能是业务错误。只在确认存在新版时补充提示，保留原始响应，不重试操作。
export async function suggestWorkbenchUpdate() {
  const current = currentWorkbenchBuild()
  if (!current || reloadStarted) return
  const version = await checkWorkbenchVersion()
  if (!version || version === current || version === lastNotifiedVersion) return
  lastNotifiedVersion = version
  protectWorkspace?.notifyUpdate?.()
}

// 只跟踪工作台自己的写入，阻止自动刷新打断操作。构建版本不决定请求能否执行。
export async function workbenchFetch(input: RequestInfo | URL, init?: RequestInit) {
  if (!currentWorkbenchBuild()) return fetch(input, init)
  const method = init?.method ?? (input instanceof Request ? input.method : "GET")
  const writing = !/^(GET|HEAD|OPTIONS)$/i.test(method)
  if (writing) {
    actionSequence++
    pendingWrites++
  }
  try {
    const response = await fetch(input, init)
    if ([400, 404, 405, 410, 412, 415, 422, 426].includes(response.status))
      void suggestWorkbenchUpdate()
    return response
  } finally {
    if (writing) pendingWrites--
  }
}

// 后台任务的首次回执只返回任务编号。浏览器还在执行请求时，不能因回执已完成就刷新。
export function trackWorkbenchTask(task: Promise<unknown>) {
  sessionActions++
  const done = () => { sessionActions-- }
  void task.then(done, done)
}

// 从接收命令到最后一段回执发完都推迟刷新。只有浏览器已开始跳转时才拒绝接手新命令。
export async function runWorkbenchSessionCommand(run: (allowed: boolean) => Promise<void>) {
  actionSequence++
  sessionActions++
  try {
    await run(!reloadStarted)
  } finally {
    sessionActions--
  }
}

// 实时流重连、标签页恢复和资源加载失败触发版本检测。仅已发现新版时安排本地空闲重试。
export function watchWorkbenchUpdates(navigating: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastInput = performance.now()
  let prefetched: HTMLLinkElement | undefined
  let stopped = false
  const active = () => {
    lastInput = performance.now()
  }
  const idle = () =>
    !stopped && !navigating() && performance.now() - lastInput >= 3000 &&
    !document.activeElement?.matches('textarea, input:not([type="button"]), [contenteditable="true"]')
  const schedule = () => {
    if (stopped || reloadStarted || !lastVersion || lastVersion === currentWorkbenchBuild()) return
    if (prefetched?.getAttribute("href") !== lastVersion) {
      prefetched?.remove()
      prefetched = document.createElement("link")
      prefetched.rel = "prefetch"
      prefetched.as = "script"
      prefetched.href = lastVersion
      document.head.append(prefetched)
    }
    if (!timer) timer = setTimeout(attempt, 3500)
  }
  const attempt = async () => {
    timer = undefined
    if (stopped || reloadStarted || !lastVersion || lastVersion === currentWorkbenchBuild()) return
    if (!idle() || updateBlocked() || changingVersion) return schedule()
    // 同一对版本已尝试过跳转时保留现场，防止代理返回旧 HTML 导致循环更新。
    try {
      const previous = readUpdate()
      if (previous?.from === currentWorkbenchBuild() && previous?.to === lastVersion) return
    } catch {
      return
    }
    const path = currentWorkbenchPath()
    await updateWorkbenchBeforeOpening(path, undefined, {
      force: true,
      stillRequested: () => idle() && currentWorkbenchPath() === path,
    })
  }
  const check = () => { void checkWorkbenchVersion(true) }
  const visible = () => {
    if (document.visibilityState === "visible") check()
  }
  const inputEvents = ["pointerdown", "keydown", "input", "wheel"]
  for (const name of inputEvents) window.addEventListener(name, active, { capture: true, passive: true })
  window.addEventListener("focus", visible)
  window.addEventListener("pageshow", visible)
  window.addEventListener("online", check)
  window.addEventListener("vite:preloadError", check)
  document.addEventListener("visibilitychange", visible)
  pendingUpdate = schedule
  return () => {
    stopped = true
    pendingUpdate = undefined
    clearTimeout(timer)
    prefetched?.remove()
    for (const name of inputEvents) window.removeEventListener(name, active, true)
    window.removeEventListener("focus", visible)
    window.removeEventListener("pageshow", visible)
    window.removeEventListener("online", check)
    window.removeEventListener("vite:preloadError", check)
    document.removeEventListener("visibilitychange", visible)
  }
}
