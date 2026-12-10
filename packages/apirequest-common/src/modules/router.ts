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
import { prepareRemoteCollectionNavigation } from "~/helpers/remote-collections"
import { workbenchNavigationItems } from "~/helpers/workbench-navigation-items"
import { prepareRequestOption } from "~/helpers/request-option-components"
import { prepareAutomationReports, prepareWorkbenchPage } from "~/helpers/workbench-page-data"
import type { WorkbenchReport } from "~/composables/workbenchReports"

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

    function showNavigationError(to: RouteLocationNormalized) {
      if (pendingNavigation?.to !== to) return

      finishLoading()
      if (pendingNavigation.errorToast !== undefined) return

      const t = getI18n()
      pendingNavigation.errorToast = toast.error(t("app.route_load_failed"), {
        duration: Infinity,
        action: {
          label: t("app.reload"),
          onClick: () => window.location.reload(),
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

      const onBeforeRouteChangePromises: Promise<any>[] = []
      const automationOverview = to.path === "/automation" && !to.query.report && !to.query.run

      if (import.meta.env.VITE_WORKBENCH_WEB &&
          workbenchNavigationItems.some(({ to: path }) => path === to.path)) {
        onBeforeRouteChangePromises.push(
          getService(InitializationService).waitForRequestContext()
        )
      }

      if (import.meta.env.VITE_WORKBENCH_WEB &&
          ["/automation", "/mock", "/history", "/ai-access", "/capture"].includes(to.path) &&
          (to.path !== "/automation" || automationOverview)) {
        const preparation = prepareWorkbenchPage(to.path, to.query)
          ?.catch((error) => console.error("Unable to prepare page data", error))
        if (automationOverview || to.path === "/ai-access") {
          if (automationOverview && preparation) to.meta.automationReports = prepareAutomationReports()
          onBeforeRouteChangePromises.push(loadRouteLocation(to))
        } else if (preparation) {
          onBeforeRouteChangePromises.push(preparation)
        }
      }

      if (
        import.meta.env.VITE_WORKBENCH_WEB &&
        (automationOverview || ["/", "/documentation"].includes(to.path))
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
            const { WorkspaceTabsService } = await import("~/services/tab/workspace-tabs")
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

    router.onError((error, to) => {
      console.error(error)
      showNavigationError(to)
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

    HOPP_MODULES.forEach((mod) => mod.onRouterInit?.(app, router))
    platform.addedHoppModules?.forEach((mod) => mod.onRouterInit?.(app, router))
  },
}
