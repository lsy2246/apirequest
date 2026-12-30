<template>
  <div>
    <div
      class="sticky top-0 z-10 flex flex-shrink-0 flex-col overflow-x-auto bg-primary"
    >
      <EnvironmentsMyEnvironment
        environment-index="Global"
        :environment="globalEnvironment"
        class="border-b border-dividerLight"
        @duplicate-global-environment="duplicateGlobalEnvironment"
        @edit-environment="editEnvironment('Global')"
      />
    </div>
    <EnvironmentsMy />

    <EnvironmentsMyDetails
      v-if="showModalDetails"
      :show="showModalDetails"
      :action="action"
      :editing-environment-index="editingEnvironmentIndex"
      :editing-variable-name="editingVariableName"
      :env-vars="envVars"
      @hide-modal="displayModalEdit(false)"
    />
    <EnvironmentsAdd
      v-if="showModalNew"
      :show="showModalNew"
      :name="editingVariableName"
      :value="editingVariableValue"
      :position="position"
      @hide-modal="displayModalNew(false)"
    />
  </div>

  <HoppSmartConfirmModal
    :show="showConfirmRemoveEnvModal"
    :title="`${t('confirm.remove_environment')}`"
    @hide-modal="showConfirmRemoveEnvModal = false"
    @resolve="removeSelectedEnvironment()"
  />
</template>

<script setup lang="ts">
import { useReadonlyStream } from "@composables/stream"
import { Environment, GlobalEnvironment } from "@apirequest/data"
import { cloneDeep } from "lodash-es"
import { computed, ref, defineAsyncComponent } from "vue"
const EnvironmentsAdd = defineAsyncComponent(() => import("./Add.vue"))
const EnvironmentsMyDetails = defineAsyncComponent(
  () => import("./my/Details.vue")
)
import { useI18n } from "~/composables/i18n"
import { useToast } from "~/composables/toast"
import { defineActionHandler } from "~/helpers/actions"
import {
  createEnvironment,
  deleteEnvironment,
  environmentsStore,
  getGlobalVariables,
  getSelectedEnvironmentIndex,
  globalEnv$,
} from "~/newstore/environments"
import { getService } from "~/modules/dioc"
import { CurrentValueService } from "~/services/current-environment-value.service"
const t = useI18n()
const toast = useToast()
const globalEnv = useReadonlyStream(globalEnv$, {
  variables: [],
} as GlobalEnvironment)
const globalEnvironment = computed<Environment>(() => ({
  id: "Global",
  name: "Global",
  variables: globalEnv.value.variables,
}))
const showConfirmRemoveEnvModal = ref(false)
const showModalNew = ref(false)
const showModalDetails = ref(false)
const action = ref<"new" | "edit">("edit")
const editingEnvironmentIndex = ref<"Global" | null>(null)
const editingVariableName = ref("")
const editingVariableValue = ref("")
const position = ref({ top: 0, left: 0 })
const displayModalNew = (shouldDisplay: boolean) => {
  showModalNew.value = shouldDisplay
}
const displayModalEdit = (shouldDisplay: boolean) => {
  action.value = "edit"
  showModalDetails.value = shouldDisplay
  if (!shouldDisplay) resetSelectedData()
}
const editEnvironment = (environmentIndex: "Global") => {
  editingEnvironmentIndex.value = environmentIndex
  action.value = "edit"
  editingVariableName.value = ""
  displayModalEdit(true)
}
const duplicateGlobalEnvironment = () => {
  createEnvironment(
    `${t("environment.global")} - ${t("action.duplicate")}`,
    cloneDeep(getGlobalVariables())
  )
  toast.success(`${t("environment.duplicated")}`)
}
const currentEnvironmentValueService = getService(CurrentValueService)
const removeSelectedEnvironment = () => {
  const selectedEnvIndex = getSelectedEnvironmentIndex()
  if (selectedEnvIndex.type === "NO_ENV_SELECTED") return
  const envID = environmentsStore.value.environments[selectedEnvIndex.index]?.id
  deleteEnvironment(selectedEnvIndex.index, envID)
  if (envID) currentEnvironmentValueService.deleteEnvironment(envID)
  toast.success(t("state.deleted"))
}
const resetSelectedData = () => {
  editingEnvironmentIndex.value = null
  editingVariableName.value = ""
  editingVariableValue.value = ""
}
defineActionHandler("modals.environment.new", () => {
  action.value = "new"
  showModalDetails.value = true
})
defineActionHandler("modals.environment.delete-selected", () => {
  showConfirmRemoveEnvModal.value = true
})
const additionalVars = ref<Environment["variables"]>([])
const envVars = () => [...globalEnv.value.variables, ...additionalVars.value]
defineActionHandler("modals.global.environment.update", ({ variables }) => {
  if (variables) {
    additionalVars.value = variables
  }
  editEnvironment("Global")
  editingVariableName.value = "Global"
})
defineActionHandler("modals.environment.add", ({ envName, variableName }) => {
  editingVariableName.value = envName
  editingVariableValue.value = variableName ?? ""
  displayModalNew(true)
})
</script>
