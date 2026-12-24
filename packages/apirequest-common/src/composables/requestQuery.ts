import { computed, type Ref } from "vue"
import type { HoppRESTResponseOriginalRequest } from "@apirequest/data"
import { splitRequestQuery } from "~/helpers/rest/request-query"

// 设计与调试共用地址栏中的查询参数，首次编辑时再将地址中的参数移入表格。
export function useRequestQuery(
  request: Ref<Pick<HoppRESTResponseOriginalRequest, "params" | "endpoint">>,
  sync: () => boolean
) {
  return computed({
    get() {
      if (!sync()) return request.value.params
      const embedded = splitRequestQuery(request.value.endpoint).params
      return embedded.length
        ? [...embedded, ...request.value.params]
        : request.value.params
    },
    set(params) {
      if (sync()) {
        request.value.endpoint = splitRequestQuery(
          request.value.endpoint
        ).endpoint
      }
      request.value.params = params
    },
  })
}
