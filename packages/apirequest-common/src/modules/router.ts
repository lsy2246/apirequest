import { HoppModule, HOPP_MODULES } from "."
import {
  createRouter,
  createWebHistory,
  loadRouteLocation,
  RouteLocationNormalized,
} from "vue-router"
import { setupLayouts } from "virtual:generated-layouts"
import generatedRoutes from "virtual:generated-pages"
import { readonly, ref } from "vue"
import { platform } from "~/platform"
import { useToast } from "@composables/toast"
import { getI18n } from "./i18n"
import { completePageProgress, startPageProgress } from "./loadingbar"
import { getService } from "./dioc"
import { InitializationService } from "~/services/initialization.service"
import { PersistenceService } from "~/services/persistence"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import { prepareRemoteCollectionNavigation } from "~/helpers/remote-collections"
import { workbenchNavigationItems } from "~/helpers/workbench-navigation-items"
import { prepareRequestOption } from "~/helpers/request-option-components"
import { prepareAutomationReports, prepareWorkbenchPage } from "~/helpers/workbench-page-data"
import { subscribeWorkbench } from "~/services/workbench-realtime.service"
import {
  checkWorkbenchVersion,
  configureWorkbenchUpdate,
  currentWorkbenchBuild,
  updateWorkbenchBeforeOpening,
  watchWorkbenchUpdates,
} from "~/helpers/workbench-update"
import type { WorkbenchReport } from "~/composables/workbenchReports"
import { settingsStore } from "~/newstore/settings"

declare module "vue-router" {
  interface RouteMeta {
    automationReports?: Promise<WorkbenchReport[]>
  }
}

const routes = [
  ...setupLayouts(generatedRoutes),
  { path: "/load-test", redirect: "/" },
]
const ROUTE_LOAD_TIMEOUT_MS = 15_000

/**
 * A reactive value signifying whether we are currently navigating
 * into the first route the application is routing into.
 * Useful, if you want to do stuff for the initial page load (for example splash screens!)
 */
const _isLoadingInitialRoute = ref(false)

/**
 * Says whether a given route looks like an initial route which
 * is loaded as the first route.
 *
 * NOTE: This function assumes Vue Router represents that initial route
 * in the way we expect (fullPath == "/" and name == undefined). If this
 * function breaks later on, most probs vue-router updated its semantics
 * and we have to correct this function.
 */
function isInitialRoute(route: RouteLocationNormalized) {
  return route.fullPath === "/" && route.name === undefined
}

/**
 * A reactive value signifying whether we are currently navigating
 * into the first route the application is routing into.
 * Useful, if you want to do stuff for the initial page load (for example splash screens!)
 *
 * NOTE: This reactive value is READONLY
 */
export const isLoadingInitialRoute = readonly(_isLoadingInitialRoute)

export default <HoppModule>{
  onVueAppInit(app) {
    const router = createRouter({
      history: createWebHistory(),
      routes,
    })
    const toast = useToast()
    if (currentWorkbenchBuild()) {
      configureWorkbenchUpdate({
        notifyUpdate: () => { toast.error(getI18n()("app.update_after_error")) },
        blocked: () => {
          const tabs = getService(WorkspaceTabsService)
          // 普通请求草稿可持久化，文件选择和进行中的请求不能通过刷新恢复。
          return Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).some(input => input.files?.length) ||
            tabs.getTabs().some(({ document }) =>
              (document.type === "request" && (!!document.cancelFunction || document.testResults === null)) ||
              (document.type === "gql-request" && document.testResults === null) ||
              (document.type === "test-runner" && ["running", "pausing", "paused"].includes(document.status))
            )
        },
        flush: () => getService(PersistenceService).saveBeforeWorkbenchUpdate(),
      })
    }
    let pendingNavigation:
      | {
          to: RouteLocationNormalized
          timeout: ReturnType<typeof setTimeout>
          errorToast?: ReturnType<typeof toast.error>
        }
      | undefined

    function finishLoading() {
      clearTimeout(pendingNavigation?.timeout)
      _isLoadingInitialRoute.value = false
      completePageProgress()
    }

    function dismissNavigationError() {
      if (pendingNavigation?.errorToast !== undefined) {
        toast.dismiss(pendingNavigation.errorToast)
      }
    }

    function showNavigationError(to: RouteLocationNormalized, updateBlocked = false) {
      if (pendingNavigation?.to !== to) return

      finishLoading()
      if (pendingNavigation.errorToast !== undefined) return

      const t = getI18n()
      pendingNavigation.errorToast = toast.error(t(updateBlocked ? "app.update_blocked" : "app.route_load_failed"), {
        duration: Infinity,
        action: {
          label: t(updateBlocked ? "action.retry" : "app.reload"),
          onClick: () => {
            if (updateBlocked) void router.push(to.fullPath)
            else window.location.assign(to.fullPath)
          },
        },
      })
    }

    router.beforeEach(async (to, from) => {
      if (platform.localDesktop && !to.matched.length) return "/"

      clearTimeout(pendingNavigation?.timeout)
      dismissNavigationError()
      pendingNavigation = {
        to,
        timeout: setTimeout(
          () => showNavigationError(to),
          ROUTE_LOAD_TIMEOUT_MS
        ),
      }
      _isLoadingInitialRoute.value = isInitialRoute(from)
      if (to.path !== from.path) startPageProgress(500)

      if (currentWorkbenchBuild() && !isInitialRoute(from)) {
        const update = await updateWorkbenchBeforeOpening(to.fullPath, undefined, {
          stillRequested: () => pendingNavigation?.to === to,
        })
        // 暂时无法刷新时继续正常导航，旧模块仍从保留目录按需加载。
        if (update === "updating" || pendingNavigation?.to !== to) return false
      }

      const onBeforeRouteChangePromises: Promise<any>[] = []
      const automationOverview = to.path === "/automation" && !to.query.report && !to.query.run

      if (import.meta.env.VITE_WORKBENCH_WEB &&
          workbenchNavigationItems.some(({ to: path }) => path === to.path)) {
        onBeforeRouteChangePromises.push(
          getService(InitializationService).waitForRequestContext()
        )
      }

      if (import.meta.env.VITE_WORKBENCH_WEB &&
          ["/automation", "/data", "/mock", "/history", "/ai-access", "/capture", "/documentation"].includes(to.path) &&
          (to.path !== "/automation" || automationOverview)) {
        const pageData = to.path === "/documentation"
          ? getService(InitializationService).waitForRequestContext().then(() =>
              settingsStore.value.ENABLE_EXPERIMENTAL_DOCUMENTATION
                ? prepareWorkbenchPage(to.path, to.query)
                : undefined
            )
          : prepareWorkbenchPage(to.path, to.query)
        const preparation = pageData?.catch((error) => console.error("Unable to prepare page data", error))
        if (automationOverview || to.path === "/ai-access") {
          if (automationOverview && preparation) to.meta.automationReports = prepareAutomationReports()
          onBeforeRouteChangePromises.push(loadRouteLocation(to))
        } else if (preparation) {
          onBeforeRouteChangePromises.push(preparation)
        }
      }

      if (
        import.meta.env.VITE_WORKBENCH_WEB &&
        (automationOverview || to.path === "/")
      ) {
        prepareRemoteCollectionNavigation()
        const collections = getService(InitializationService).ensureWorkspaceCollections()
        if (automationOverview) {
          void collections.catch((error) => console.error("Unable to load workspace collections", error))
        } else {
          onBeforeRouteChangePromises.push(collections)
        }
      }

      if (
        import.meta.env.VITE_WORKBENCH_WEB &&
        (to.path === "/" ||
          to.path === "/oauth" ||
          (to.path === "/automation" && typeof to.query.run === "string"))
      ) {
        onBeforeRouteChangePromises.push(
          getService(InitializationService).ensureWorkspaceTabs().then(async () => {
            if (to.path !== "/") return
            const document = getService(WorkspaceTabsService).currentActiveTab.value?.document
            if (document?.type === "request" &&
                (!document.requestModePreference || document.requestModePreference === "debug"))
              await prepareRequestOption(document.optionTabPreference)
          })
        )
      }

      HOPP_MODULES.forEach((mod) => {
        const res = mod.onBeforeRouteChange?.(to, from, router)
        if (res) onBeforeRouteChangePromises.push(res)
      })
      platform.addedHoppModules?.forEach((mod) => {
        const res = mod.onBeforeRouteChange?.(to, from, router)
        if (res) onBeforeRouteChangePromises.push(res)
      })

      await Promise.all(onBeforeRouteChangePromises)
    })

    router.onError(async (error, to) => {
      console.error(error)
      if (pendingNavigation?.to !== to) return
      const update = await updateWorkbenchBeforeOpening(to.fullPath, undefined, {
        force: true,
        stillRequested: () => pendingNavigation?.to === to,
      })
      if (update !== "updating") showNavigationError(to, update === "blocked")
    })

    // Instead of this a better architecture is for the router
    // module to expose a stream of router events that can be independently
    // subbed to
    router.afterEach((to) => {
      if (pendingNavigation?.to === to) {
        finishLoading()
        dismissNavigationError()
        pendingNavigation = undefined
      }

      platform.analytics?.logPageView(to.fullPath)

      HOPP_MODULES.forEach((mod) => {
        mod.onAfterRouteChange?.(to, router)
      })
      platform.addedHoppModules?.forEach((mod) => {
        mod.onAfterRouteChange?.(to, router)
      })
    })

    app.use(router)
    if (import.meta.env.VITE_WORKBENCH_WEB || platform.localDesktop) {
      void router.isReady().then(async () => {
        const { bindWorkbenchSession } = await import("~/helpers/workbench-session-connection")
        bindWorkbenchSession(router)
      })
    }

    if (currentWorkbenchBuild()) {
      const stopWatching = watchWorkbenchUpdates(() => !!pendingNavigation)
      // 共用工作台事件流。服务切换后重连会发送 resync，也覆盖休眠后恢复的标签页。
      void router.isReady().then(() => {
        const unsubscribe = subscribeWorkbench("backend", ["frontend"], () => {
          void checkWorkbenchVersion(true)
        })
        app.onUnmount(unsubscribe)
      })
      app.onUnmount(stopWatching)
    }

    HOPP_MODULES.forEach((mod) => mod.onRouterInit?.(app, router))
    platform.addedHoppModules?.forEach((mod) => mod.onRouterInit?.(app, router))
  },
}
