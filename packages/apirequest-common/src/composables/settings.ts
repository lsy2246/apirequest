import { Ref } from "vue"
import type { KeysMatching } from "~/types/ts-utils"
import {
  applySetting,
  applyNestedSetting,
  settingsStore,
  SettingsDef,
} from "~/newstore/settings"
import { pluck, distinctUntilChanged } from "rxjs/operators"
import { useStream, useStreamStatic } from "./stream"

export function useSetting<K extends keyof SettingsDef>(
  settingKey: K
): Ref<SettingsDef[K]> {
  return useStream(
    settingsStore.subject$.pipe(pluck(settingKey), distinctUntilChanged()),
    settingsStore.value[settingKey],
    (value: SettingsDef[K]) => {
      applySetting(settingKey, value)
    }
  )
}

export function useNestedSetting<
  K extends KeysMatching<SettingsDef, Record<string, unknown>>,
  P extends keyof SettingsDef[K],
>(settingKey: K, property: P): Ref<SettingsDef[K][P]> {
  return useStream(
    settingsStore.subject$.pipe(
      pluck(settingKey),
      pluck(property),
      distinctUntilChanged()
    ),
    settingsStore.value[settingKey][property],
    (value: SettingsDef[K][P]) => {
      applyNestedSetting(settingKey, property, value)
    }
  )
}

/**
 * A static version (does not require component setup)
 * of `useSetting`
 */
export function useSettingStatic<K extends keyof SettingsDef>(
  settingKey: K
): [Ref<SettingsDef[K]>, () => void] {
  return useStreamStatic(
    settingsStore.subject$.pipe(pluck(settingKey), distinctUntilChanged()),
    settingsStore.value[settingKey],
    (value: SettingsDef[K]) => {
      applySetting(settingKey, value)
    }
  )
}
