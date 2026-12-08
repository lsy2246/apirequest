import type { RESTOptionTabs } from "~/components/http/RequestOptions.vue"
import { defineAsyncComponent, type Component } from "vue"

export const requestOptionLoaders = {
  bodyParams: () => import("~/components/http/Body.vue"),
  headers: () => import("~/components/http/Headers.vue"),
  preRequestScript: () => import("~/components/http/PreRequestScript.vue"),
  tests: () => import("~/components/http/Tests.vue"),
  requestVariables: () => import("~/components/http/RequestVariables.vue"),
  scriptEditor: () => import("~/components/MonacoScriptEditor.vue"),
}
type LazyOption = keyof typeof requestOptionLoaders
const prepared: Partial<Record<LazyOption, Component>> = {}

export async function prepareRequestOption(tab?: RESTOptionTabs) {
  if (tab && tab in requestOptionLoaders) {
    const option = tab as LazyOption
    prepared[option] = (await requestOptionLoaders[option]()).default
    if (tab === "preRequestScript" || tab === "tests") {
      prepared.scriptEditor = (await requestOptionLoaders.scriptEditor()).default
      const { loader } = await import("@guolao/vue-monaco-editor")
      await loader.init()
    }
  }
}

export function getRequestOptionComponent(tab: LazyOption): Component {
  return prepared[tab] ?? defineAsyncComponent(async () =>
    (await requestOptionLoaders[tab]()).default as Component
  )
}
