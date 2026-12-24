import type { HoppRESTRequest } from "@apirequest/data"
import type { InjectionKey, Ref } from "vue"

// 仅接口设计页提供字段说明的编辑上下文，调试页复用输入控件。
export const fieldOwnerKey: InjectionKey<Ref<HoppRESTRequest> | undefined> = Symbol("requestFieldOwner")
