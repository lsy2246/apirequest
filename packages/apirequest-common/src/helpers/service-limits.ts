import { ref } from "vue"
import { capacityDefaults, type WorkbenchCapacity } from "@apirequest/data"

// 编辑器与网络层分离，容量回读时一次性替换视图，避免渲染中出现新旧值混用。
export const serviceLimits = ref<WorkbenchCapacity>({ ...capacityDefaults })
