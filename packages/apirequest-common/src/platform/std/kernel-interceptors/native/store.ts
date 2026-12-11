import { Service } from "dioc"
import type { RelayRequest } from "@apirequest/kernel"
import { Store } from "~/kernel/store"
import * as E from "fp-ts/Either"
import {
  convertRequestSettings,
  requestSettingsSchema,
  type InputRequestSettings,
} from "~/helpers/functional/request-settings"

const STORE_NAMESPACE = "interceptors.native.v1"
const SETTINGS_KEY = "requestSettings"

const defaultSettings: InputRequestSettings = {
  security: {
    verifyHost: true,
    verifyPeer: true,
  },
  options: {
    followRedirects: true,
  },
}

export class KernelInterceptorNativeStore extends Service {
  public static readonly ID = "KERNEL_NATIVE_INTERCEPTOR_STORE"

  private settings = defaultSettings
  private initialization?: Promise<void>
  private initializationFailed = false

  async onServiceInit(): Promise<void> {
    this.initialization = this.initialize()
    await this.initialization
  }

  async whenReady(): Promise<void> {
    await this.initialization
    if (this.initializationFailed)
      throw new Error("Request settings could not be loaded")
  }

  private async initialize(): Promise<void> {
    try {
      const initResult = await Store.init()
      if (E.isLeft(initResult)) throw initResult.left

      const result = await Store.get<unknown>(STORE_NAMESPACE, SETTINGS_KEY)
      if (E.isLeft(result)) throw result.left
      this.settings = result.right == null ? defaultSettings : requestSettingsSchema.parse(result.right)

      const watcher = await Store.watch(STORE_NAMESPACE, SETTINGS_KEY)
      watcher.on("change", ({ value }: { value?: unknown }) => {
        if (value == null) {
          this.settings = defaultSettings
          return
        }
        const settings = requestSettingsSchema.safeParse(value)
        if (settings.success) this.settings = settings.data
      })
    } catch (error) {
      this.initializationFailed = true
      console.error("[NativeStore] Failed to load request settings", error)
    }
  }

  public completeRequest(
    request: Omit<RelayRequest, "proxy" | "security" | "meta">
  ): RelayRequest {
    return { ...request, ...convertRequestSettings(this.settings) }
  }

  public getSettings(): InputRequestSettings {
    return this.settings
  }

  public async saveSettings(settings: InputRequestSettings): Promise<void> {
    const normalized = requestSettingsSchema.parse(settings)
    const result = await Store.set(STORE_NAMESPACE, SETTINGS_KEY, normalized)
    if (E.isLeft(result)) {
      console.error("[NativeStore] Failed to save request settings", result.left)
    }
    this.settings = normalized
  }
}
