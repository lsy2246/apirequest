import { HoppModule } from ".";
import { ref, onMounted } from "vue";
import { usePwaPrompt } from "@composables/pwa";
import { registerSW } from "virtual:pwa-register";
import { currentWorkbenchBuild } from "~/helpers/workbench-update";

export type HoppPWARegistrationStatus =
  | { status: "NOT_INSTALLED" }
  | { status: "INSTALLED"; registration: ServiceWorkerRegistration | undefined }
  | { status: "INSTALL_FAILED"; error: any }

export const pwaNeedsRefresh = ref(false)
export const pwaReadyForOffline = ref(false)
export const pwaDefferedPrompt = ref<Event | null>(null)
export const pwaRegistered = ref<HoppPWARegistrationStatus>({
  status: "NOT_INSTALLED",
})

let updateApp: (reloadPage?: boolean) => Promise<void> | undefined
let reloadRequested = false

export const refreshAppForPWAUpdate = async () => {
  reloadRequested = true
  if (pwaNeedsRefresh.value && pwaRegistered.value.status === "INSTALLED" &&
    !pwaRegistered.value.registration?.waiting) {
    // The latest worker is already active. Reload only on the user's action.
    window.location.reload()
    return
  }
  await updateApp?.(true)
}

export const installPWA = async () => {
  if (pwaDefferedPrompt.value) {
    ;(pwaDefferedPrompt.value as any).prompt()
    const { outcome }: { outcome: string } = await (
      pwaDefferedPrompt.value as any
    ).userChoice

    if (outcome === "accepted") {
      console.info("apirequest was installed successfully.")
    } else {
      console.info(
        "apirequest could not be installed. (Installation rejected by user.)"
      )
    }

    pwaDefferedPrompt.value = null
  }
}

// TODO: Update install prompt stuff

export default <HoppModule>{
  onVueAppInit() {
    window.addEventListener("beforeinstallprompt", (event) => {
      pwaDefferedPrompt.value = event
    })

    updateApp = registerSW({
      immediate: true,
      onNeedRefresh() {
        pwaNeedsRefresh.value = true
      },
      onNeedReload() {
        // Updating the worker must not interrupt an open editor or running API.
        if (reloadRequested) window.location.reload()
        else pwaNeedsRefresh.value = true
      },
      onOfflineReady() {
        pwaReadyForOffline.value = true
      },
      onRegistered(registration) {
        pwaRegistered.value = {
          status: "INSTALLED",
          registration,
        }
      },
      onRegisterError(error) {
        pwaRegistered.value = {
          status: "INSTALL_FAILED",
          error,
        }
      },
    })
  },
  onRootSetup() {
    onMounted(() => {
      if (!currentWorkbenchBuild()) usePwaPrompt()
    })
  },
}
