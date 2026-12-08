import { getKernelMode, initKernel } from "@apirequest/kernel";
import { Log } from "./kernel/log";
import { HOPP_MODULES } from "@modules/.";
import { createApp } from "vue";

import { PlatformDef, setPlatformDef } from "./platform";

import "nprogress/nprogress.css"
import "../assets/scss/styles.scss"
import "../assets/scss/tailwind.scss"
import "../assets/themes/themes.scss"
import "../assets/scss/workbench.scss"

import "unfonts.css"

import App from "./App.vue";
import { getService } from "./modules/dioc";
import { InitializationService } from "./services/initialization.service";
import { prepareRemoteCollectionNavigation } from "./helpers/remote-collections";

export async function createHoppApp(
  el: string | Element,
  platformDef: PlatformDef
) {
  performance.mark("workbench-entry")
  initKernel(getKernelMode())

  // initialize the kernel log module (opens the log file on desktop,
  // no-op on web). also drains any `diag()` entries that were buffered
  // during module evaluation (before `initKernel()` ran) so they make
  // it to the log file on disk
  Log.init().catch((err) => console.warn("[kernel-log] init failed:", err))

  setPlatformDef(platformDef)
  const initialQuery = new URLSearchParams(location.search)
  if (import.meta.env.VITE_WORKBENCH_WEB &&
      ["/", "/load-test", "/documentation", "/automation"].includes(location.pathname) &&
      !(location.pathname === "/automation" && (initialQuery.has("report") || initialQuery.has("run")))) {
    prepareRemoteCollectionNavigation()
  }

  const app = createApp(App)

  // Initialize core services before app mounting
  const initService = getService(InitializationService)

  await initService.initPre()

  const authAndSync = initService.startWorkspace().then(() => {
    performance.mark("workbench-ready")
  }).catch(() => {
    console.error(
      "Failed connecting to the backend, make sure the service is running and accessible on the network"
    )
  })

  if (window.__APIREQUEST_NATIVE__) await authAndSync

  HOPP_MODULES.forEach((mod) => mod.onVueAppInit?.(app))
  platformDef.addedHoppModules?.forEach((mod) => mod.onVueAppInit?.(app))

  app.mount(el)

  await authAndSync
  await initService.initPost()
}
