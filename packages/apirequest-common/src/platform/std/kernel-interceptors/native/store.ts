import { Service } from "dioc"
import type { RelayRequest } from "@apirequest/kernel"
import { Store } from "~/kernel/store"
import * as E from "fp-ts/Either"
import {
  convertRequestSettings,
  type InputRequestSettings,
} from "~/helpers/functional/request-settings"

const STORE_NAMESPACE = "interceptors.native.v1"
const SETTINGS_KEY = "settings"
const DEFAULT_SLOT = "*"

interface StoredData {
  version: string
  domains: Record<string, InputRequestSettings>
  lastUpdated: string
}

const defaultSettings: InputRequestSettings = {
  version: "v1",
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

      const result = await Store.get<StoredData>(STORE_NAMESPACE, SETTINGS_KEY)
      if (E.isLeft(result)) throw result.left

      // Keep the saved default slot and remove the discarded host entries.
      const stored = result.right?.domains
      this.settings = stored?.[DEFAULT_SLOT] ?? defaultSettings
      if (stored && Object.keys(stored).some((key) => key !== DEFAULT_SLOT)) {
        await this.saveSettings(this.settings)
      }

      const watcher = await Store.watch(STORE_NAMESPACE, SETTINGS_KEY)
      watcher.on("change", ({ value }: { value?: unknown }) => {
        const stored = value as StoredData | undefined
        this.settings = stored?.domains?.[DEFAULT_SLOT] ?? defaultSettings
      })
    } catch (error) {
      this.initializationFailed = true
      console.error("[NativeStore] Failed to load request settings", error)
    }
  }

  public completeRequest(
    request: Omit<RelayRequest, "proxy" | "security" | "meta">
  ): RelayRequest {
    const effective = convertRequestSettings(this.settings)
    if (E.isLeft(effective)) throw effective.left
    return { ...request, ...effective.right }
  }

  public getSettings(): InputRequestSettings {
    return this.settings
  }

  public async saveSettings(settings: InputRequestSettings): Promise<void> {
    this.settings = settings
    const stored: StoredData = {
      version: "v1",
      domains: { [DEFAULT_SLOT]: settings },
      lastUpdated: new Date().toISOString(),
    }

    const result = await Store.set(STORE_NAMESPACE, SETTINGS_KEY, stored)
    if (E.isLeft(result)) {
      console.error("[NativeStore] Failed to save request settings", result.left)
    }
  }
}
