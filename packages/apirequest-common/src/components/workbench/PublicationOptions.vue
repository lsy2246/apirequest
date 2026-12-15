<template>
  <div class="flex flex-col items-start gap-2">
    <WorkbenchToggle v-model="shareHistory"
      >允许持有链接的人查看和对比历史版本</WorkbenchToggle
    >
    <WorkbenchToggle v-model="notify">发布或更新后发送通知</WorkbenchToggle>
    <NotificationChannelPicker
      v-if="notify"
      ref="picker"
      v-model="channelIDs"
      class="w-full"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue"
import type { PublicationOptions } from "@apirequest/data"
import NotificationChannelPicker from "./NotificationChannelPicker.vue"
import WorkbenchToggle from "./Toggle.vue"

const props = defineProps<{ initial?: PublicationOptions }>()
const shareHistory = ref(props.initial?.shareHistory ?? false)
const channelIDs = ref([...(props.initial?.channelIDs ?? [])])
const notify = ref(channelIDs.value.length > 0)
const picker = ref<InstanceType<typeof NotificationChannelPicker>>()
async function readChanges(): Promise<PublicationOptions | undefined> {
  const nextChannels = notify.value ? [...channelIDs.value] : []
  const sameChannels =
    JSON.stringify(nextChannels) ===
    JSON.stringify(props.initial?.channelIDs ?? [])
  if (notify.value && !nextChannels.length) throw new Error("请先选择通知渠道")
  if (notify.value && !sameChannels && !(await picker.value?.validate()))
    throw new Error("请至少选择一个可用的通知渠道")
  if (
    sameChannels &&
    shareHistory.value === (props.initial?.shareHistory ?? false)
  )
    return undefined
  return { shareHistory: shareHistory.value, channelIDs: nextChannels }
}
defineExpose({ readChanges })
</script>
