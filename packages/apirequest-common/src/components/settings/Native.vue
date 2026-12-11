<template>
  <fieldset :disabled="!settingsReady" class="flex min-w-0 flex-col">
    <p v-if="loadError" role="alert" class="text-red-500">
      {{ t("history_results.error") }}
    </p>
    <div class="flex flex-col space-y-4">
      <div class="flex items-center">
        <WorkbenchToggle
          :on="requestSettings.security?.verifyHost"
          @change="toggleVerifyHost"
        >
          {{ t("settings.verify_host") }}
        </WorkbenchToggle>
      </div>

      <div class="flex items-center">
        <WorkbenchToggle
          :on="requestSettings.security?.verifyPeer"
          @change="toggleVerifyPeer"
        >
          {{ t("settings.verify_peer") }}
        </WorkbenchToggle>
      </div>

      <div class="flex items-center">
        <WorkbenchToggle
          :on="requestSettings.options?.followRedirects ?? true"
          @change="toggleFollowRedirects"
        >
          {{ t("settings.follow_redirects") }}
        </WorkbenchToggle>
      </div>

      <div class="flex space-x-4">
        <HoppButtonSecondary
          :icon="IconFileBadge"
          :label="t('settings.ca_certificates')"
          outline
          @click="showCACertModal = true"
        />
        <HoppButtonSecondary
          :icon="IconFileKey"
          :label="t('settings.client_certificates')"
          outline
          @click="showClientCertModal = true"
        />
      </div>

      <div class="flex items-center">
        <WorkbenchToggle
          :on="!!requestSettings.proxy"
          @change="toggleProxy"
        >
          {{ t("settings.proxy") }}
        </WorkbenchToggle>
      </div>
      <p class="my-1 text-secondaryLight">
        {{
          t(
            platform.localDesktop
              ? "settings.proxy_capabilities"
              : "settings.local_proxy_capabilities"
          )
        }}
      </p>
      <div
        v-if="requestSettings.proxy"
        class="flex flex-col space-y-2"
      >
        <HoppSmartInput
          :model-value="proxyURL"
          :placeholder="' '"
          :label="t('settings.proxy_url')"
          input-styles="floating-input !border-0"
          @update:model-value="updateProxyUrl"
        />
        <p class="my-1 text-secondaryLight">
          {{
            t("settings.proxy_auth", {
              url: "socks5://user:pass@127.0.0.1:1080",
            })
          }}
        </p>
      </div>
    </div>

    <HoppSmartModal
      v-if="showClientCertModal"
      dialog
      :title="t('settings.client_certificates')"
      @close="showClientCertModal = false"
    >
      <template #body>
        <HoppSmartTabs v-model="certType">
          <HoppSmartTab id="pem" label="PEM">
            <div class="p-4 space-y-4">
              <div class="flex flex-col space-y-2">
                <label>{{ t("settings.certificate") }}</label>
                <HoppButtonSecondary
                  :icon="
                    requestSettings.security?.certificates
                      ?.client?.kind === 'pem' &&
                    requestSettings.security?.certificates
                      ?.client?.cert
                      ? IconFile
                      : IconPlus
                  "
                  :label="
                    (requestSettings.security?.certificates
                      ?.client?.kind === 'pem' &&
                      requestSettings.security?.certificates
                        ?.client?.cert?.name) ||
                    t('settings.select_file')
                  "
                  outline
                  @click="pickPEMCertificate"
                />
              </div>
              <div class="flex flex-col space-y-2">
                <label>{{ t("settings.key") }}</label>
                <HoppButtonSecondary
                  :icon="
                    requestSettings.security?.certificates
                      ?.client?.kind === 'pem' &&
                    requestSettings.security?.certificates
                      ?.client?.key
                      ? IconFile
                      : IconPlus
                  "
                  :label="
                    (requestSettings.security?.certificates
                      ?.client?.kind === 'pem' &&
                      requestSettings.security?.certificates
                        ?.client?.key?.name) ||
                    t('settings.select_file')
                  "
                  outline
                  @click="pickPEMKey"
                />
              </div>
            </div>
          </HoppSmartTab>
          <HoppSmartTab id="pfx" label="PFX">
            <div class="p-4 space-y-4">
              <div class="flex flex-col space-y-2">
                <label>{{ t("settings.certificate") }}</label>
                <HoppButtonSecondary
                  :icon="
                    requestSettings.security?.certificates
                      ?.client?.kind === 'pfx' &&
                    requestSettings.security?.certificates
                      ?.client?.data
                      ? IconFile
                      : IconPlus
                  "
                  :label="
                    (requestSettings.security?.certificates
                      ?.client?.kind === 'pfx' &&
                      requestSettings.security?.certificates
                        ?.client?.data?.name) ||
                    t('settings.select_file')
                  "
                  outline
                  @click="pickPFXCertificate"
                />
              </div>
              <div class="border border-divider rounded">
                <HoppSmartInput
                  v-model="pfxPassword"
                  type="password"
                  :label="t('settings.password')"
                  input-styles="floating-input !border-0"
                  :placeholder="' '"
                  @update:model-value="updatePFXPassword"
                />
              </div>
            </div>
          </HoppSmartTab>
        </HoppSmartTabs>
      </template>
      <template #footer>
        <div class="flex justify-end">
          <HoppButtonPrimary
            :label="t('action.done')"
            :disabled="isClientCertIncomplete"
            @click="showClientCertModal = false"
          />
          <HoppButtonSecondary
            :label="t('action.clear')"
            @click="clearClientCerts"
          />
        </div>
      </template>
    </HoppSmartModal>

    <HoppSmartModal
      v-if="showCACertModal"
      dialog
      :title="t('settings.ca_certificates')"
      @close="showCACertModal = false"
    >
      <template #body>
        <div class="flex flex-col space-y-4">
          <ul class="mx-4 border border-divider rounded">
            <li
              v-for="(cert, index) in requestSettings.security
                ?.certificates?.ca"
              :key="index"
              class="flex border-dividerDark px-2 items-center justify-between"
              :class="{ 'border-t border-dividerDark': index !== 0 }"
            >
              <div class="truncate">{{ cert.name }}</div>
              <div class="flex items-center">
                <HoppButtonSecondary
                  v-tippy="{ theme: 'tooltip' }"
                  :icon="cert.include ? IconCheckCircle : IconCircle"
                  :title="
                    cert.include ? t('action.turn_off') : t('action.turn_on')
                  "
                  color="green"
                  @click="toggleCACertFromStore(index)"
                />
                <HoppButtonSecondary
                  v-tippy="{ theme: 'tooltip' }"
                  :icon="IconTrash"
                  :title="t('action.remove')"
                  @click="clearCACert(index)"
                />
              </div>
            </li>
          </ul>

          <div class="flex flex-col space-y-2 mx-4">
            <HoppButtonSecondary
              :icon="IconPlus"
              :label="t('settings.add_cert_file')"
              outline
              @click="pickCACertificate"
            />
          </div>
          <p class="text-center text-secondaryLight">
            {{ t("settings.ca_certificates_support") }}
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end">
          <HoppButtonPrimary
            :label="t('action.done')"
            @click="showCACertModal = false"
          />
        </div>
      </template>
    </HoppSmartModal>
  </fieldset>
</template>

<script setup lang="ts">
import WorkbenchToggle from "~/components/workbench/Toggle.vue"
import { ref, computed, onMounted } from "vue"
import { useService } from "dioc/vue"
import { useI18n } from "@composables/i18n"
import { useCertificatePicker } from "@composables/picker"
import { KernelInterceptorNativeStore } from "~/platform/std/kernel-interceptors/native/store"
import { platform } from "~/platform"
import {
  proxyURLWithCredentials,
  type InputRequestSettings,
} from "~/helpers/functional/request-settings"

import IconTrash from "~icons/lucide/trash"
import IconCheckCircle from "~icons/lucide/check-circle"
import IconCircle from "~icons/lucide/circle"
import IconFile from "~icons/lucide/file"
import IconPlus from "~icons/lucide/plus"
import IconFileKey from "~icons/lucide/file-key"
import IconFileBadge from "~icons/lucide/file-badge"

const t = useI18n()
const store = useService(KernelInterceptorNativeStore)
const settingsReady = ref(false)
const loadError = ref(false)

const requestSettings = ref(store.getSettings())
const proxyURL = computed(() =>
  proxyURLWithCredentials(requestSettings.value.proxy)
)

const showClientCertModal = ref(false)
const showCACertModal = ref(false)
const isClientCertIncomplete = computed(() => {
  const client = requestSettings.value.security?.certificates?.client
  if (!client) return false

  return client.kind === "pem"
    ? !client.cert || !client.key
    : !client.data || !client.password
})

const {
  certType,
  pfxPassword,
  pickPEMCertificate,
  pickPEMKey,
  pickPFXCertificate,
  pickCACertificate,
} = useCertificatePicker({
  async onPEMCertChange(file) {
    if (!file) return

    const client = requestSettings.value.security?.certificates?.client
    const cert = {
      include: true,
      name: file.name,
      size: file.size,
      lastModified: new Date(file.lastModified).toISOString(),
      content: new Uint8Array(await file.arrayBuffer()),
    }

    updateSettings({
      security: {
        certificates: {
          client: {
            kind: "pem",
            cert,
            key: client?.kind === "pem" ? client.key : undefined,
          },
        },
      },
    })
  },
  async onPEMKeyChange(file) {
    if (!file) return

    const client = requestSettings.value.security?.certificates?.client
    const key = {
      include: true,
      name: file.name,
      size: file.size,
      lastModified: new Date(file.lastModified).toISOString(),
      content: new Uint8Array(await file.arrayBuffer()),
    }

    updateSettings({
      security: {
        certificates: {
          client: {
            kind: "pem",
            key,
            cert: client?.kind === "pem" ? client.cert : undefined,
          },
        },
      },
    })
  },
  async onPFXChange(file) {
    if (!file) return

    const data = {
      include: true,
      name: file.name,
      size: file.size,
      lastModified: new Date(file.lastModified).toISOString(),
      content: new Uint8Array(await file.arrayBuffer()),
    }

    updateSettings({
      security: {
        certificates: {
          client: {
            kind: "pfx",
            data,
            password: pfxPassword.value,
          },
        },
      },
    })
  },
  async onCACertAdd(file) {
    const cert = {
      include: true,
      name: file.name,
      size: file.size,
      lastModified: new Date(file.lastModified).toISOString(),
      content: new Uint8Array(await file.arrayBuffer()),
    }

    const currentCerts = requestSettings.value.security?.certificates?.ca ?? []

    updateSettings({
      security: {
        certificates: {
          ca: [...currentCerts, cert],
        },
      },
    })
  },
})

function updateSettings(newSettings: Partial<InputRequestSettings>) {
  if (!settingsReady.value) return
  const currentSettings = requestSettings.value

  requestSettings.value = {
    ...currentSettings,
    ...newSettings,
    security: {
      ...currentSettings.security,
      ...newSettings.security,
      certificates: {
        ...currentSettings.security?.certificates,
        ...newSettings.security?.certificates,
      },
    },
    options: {
      ...currentSettings.options,
      ...newSettings.options,
    },
  }

  void store.saveSettings(requestSettings.value)
}

function toggleVerifyHost() {
  updateSettings({
    security: {
      verifyHost: !requestSettings.value.security?.verifyHost,
    },
  })
}

function toggleVerifyPeer() {
  updateSettings({
    security: {
      verifyPeer: !requestSettings.value.security?.verifyPeer,
    },
  })
}

function toggleFollowRedirects() {
  const currentValue = requestSettings.value.options?.followRedirects ?? true

  updateSettings({
    options: {
      followRedirects: !currentValue,
    },
  })
}

function toggleProxy() {
  updateSettings({
    proxy: requestSettings.value.proxy
      ? undefined
      : { url: "" },
  })
}

function updateProxyUrl(value: string) {
  const current = requestSettings.value.proxy
  updateSettings({
    proxy: { ...current, url: value, auth: undefined },
  })
}

function updatePFXPassword(value: string) {
  const currentClient = requestSettings.value.security?.certificates?.client
  if (currentClient?.kind !== "pfx") return

  updateSettings({
    security: {
      certificates: {
        client: {
          ...currentClient,
          password: value,
        },
      },
    },
  })
}

function toggleCACertFromStore(index: number) {
  const currentCerts = requestSettings.value.security?.certificates?.ca ?? []
  const newCerts = [...currentCerts]
  newCerts[index] = {
    ...newCerts[index],
    include: !newCerts[index].include,
  }

  updateSettings({
    security: {
      certificates: {
        ca: newCerts,
      },
    },
  })
}

function clearCACert(index: number) {
  const currentCerts = requestSettings.value.security?.certificates?.ca ?? []
  const newCerts = [...currentCerts]
  newCerts.splice(index, 1)

  updateSettings({
    security: {
      certificates: {
        ca: newCerts.length ? newCerts : undefined,
      },
    },
  })
}

function clearClientCerts() {
  updateSettings({
    security: {
      certificates: {
        client: undefined,
      },
    },
  })
}

onMounted(async () => {
  try {
    await store.whenReady()
    requestSettings.value = store.getSettings()
    settingsReady.value = true
  } catch {
    loadError.value = true
  }
})
</script>
