<template>
  <div>
    <div
      v-if="isLoadingInitialRoute"
      class="flex min-h-screen flex-col items-center justify-center"
    >
      <HoppSmartSpinner />
    </div>
    <ErrorPage v-if="errorInfo !== null" :error="errorInfo" />
    <RouterView v-else />
    <Toaster
      :theme="colorMode.value === 'light' ? 'light' : 'dark'"
      position="bottom-right"
      :duration="3000"
      :visible-toasts="3"
      :toast-options="{ classes: { toast: 'workbench-toast' } }"
      close-button
    />
  </div>
</template>

<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import ErrorPage, { ErrorPageData } from "~/pages/_.vue";
import { HOPP_MODULES } from "@modules/.";
import { isLoadingInitialRoute } from "@modules/router";
import { useI18n } from "@composables/i18n";
import { APP_IS_IN_DEV_MODE } from "@helpers/dev";
import { platform } from "./platform";
import { Toaster } from "@apirequest/ui";
import { useColorMode } from "@composables/theming";

const t = useI18n()
const colorMode = useColorMode()

const errorInfo = ref<ErrorPageData | null>(null)

if (import.meta.env.VITE_WORKBENCH_WEB) {
  const router = useRouter()
  const startup = document.querySelector("[data-workbench-startup]")
  if (startup) {
    onMounted(async () => {
      try {
        await router.isReady()
        const styles = document.querySelectorAll<HTMLLinkElement>("[data-workbench-styles]")
        await Promise.all(Array.from(styles, (link) => {
          if (link.media === "all") return
          return new Promise<void>((resolve, reject) => {
            link.addEventListener("load", () => resolve(), { once: true })
            link.addEventListener("error", reject, { once: true })
          })
        }))
        await nextTick()
        requestAnimationFrame(() => {
          startup.remove()
          document.getElementById("workbench-startup-css")?.remove()
          document.getElementById("app")?.removeAttribute("inert")
          performance.mark("workbench-layout-ready")
        })
      } catch {
        startup.dispatchEvent(new Event("workbench-startup-error"))
      }
    })
  }
}

// App Crash Handler
// If the below code gets more complicated, move this onto a module
const formatErrorMessage = (err: Error | null | undefined) => {
  if (!err) return null
  return `${err.name}: ${err.message}`
}

// App Crash Handler is only a thing in Dev Mode
if (APP_IS_IN_DEV_MODE) {
  window.onerror = (_, _1, _2, _3, err) => {
    errorInfo.value = {
      statusCode: 500,
      message: formatErrorMessage(err) ?? t("error.something_went_wrong"),
    }

    // Returning false here will not cancel the error and will log it to console
    return false
  }
}

// Run module root component setup code
HOPP_MODULES.forEach((mod) => mod.onRootSetup?.())
platform.addedHoppModules?.forEach((mod) => mod.onRootSetup?.())
</script>
