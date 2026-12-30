import { getService } from "~/modules/dioc"
import { KernelInterceptorNativeStore } from "~/platform/std/kernel-interceptors/native/store"
import { serializeRelayRequest } from "~/helpers/relay-request"
import { localRelayStatus } from "~/helpers/request-feedback"
import { cloneDeep } from "lodash-es";
import * as E from "fp-ts/Either";
import {freezeLoadBodies,type LoadTableSample} from "@apirequest/data"
import type { HoppRESTRequest } from "@apirequest/data";
import type { KernelInterceptorService } from "~/services/kernel-interceptor.service";
import type { HoppInheritedProperty } from "~/helpers/types/HoppInheritedProperties";
import { RESTRequest } from "~/helpers/kernel/rest/request";
import { getEffectiveRESTRequest } from "~/helpers/utils/EffectiveURL";
import { getEffectiveVariablesForRequest, filterNonEmptyEnvironmentVariables } from "~/helpers/utils/environments";
import { requestEnvironment } from "../request-environment"
import { environmentsStore, getAggregateEnvsWithCurrentValue } from "~/newstore/environments";
import { LoadTestRunner, LoadTestServiceLimitError, LoadTestTimeoutError } from "./runner";

export async function prepareLoadTest(
  request: HoppRESTRequest,
  inherited: HoppInheritedProperty | undefined,
  interceptor: KernelInterceptorService,
  environmentID?: string,
  sample?:LoadTableSample
) {
  // 冻结本次压测的请求头和环境；运行时编辑原请求不影响已确认的目标。
  const snapshot = cloneDeep(request)
  const environment = environmentID === undefined ? undefined
    : requestEnvironment(environmentID, environmentsStore.value.environments)
  if (environmentID && !environment?.id) throw new Error("Load environment not found")
  snapshot.headers = [
    ...(inherited?.headers.map((item) => ({ ...item.inheritedHeader })) ?? []),
    ...snapshot.headers,
  ]
  const variables = filterNonEmptyEnvironmentVariables(
    getEffectiveVariablesForRequest(
      snapshot.requestVariables,
      inherited?.variables,
      getAggregateEnvsWithCurrentValue(environment)
    )
  )
  const effective = await getEffectiveRESTRequest(
    snapshot,
    { id: "load-test", name: "Load test", variables },
    true
  )
  const target = new URL(effective.effectiveFinalURL)
  if (!["http:", "https:"].includes(target.protocol))
    throw new Error("Only HTTP and HTTPS requests can be load tested")
  const template = await RESTRequest.toRequest(effective)
  const next=sample?freezeLoadBodies(sample):undefined
  if(next && (["GET","HEAD"].includes(snapshot.method)||template.content?.kind!=="json"))throw Error("表数据仅用于 JSON 请求正文")
  if (import.meta.env.VITE_WORKBENCH_WEB) {
    const settings = getService(KernelInterceptorNativeStore)
    await settings.whenReady()
    const relay = await serializeRelayRequest(settings.completeRequest(template))
    return { relay, target: target.origin, method: snapshot.method }
  }

  const runner = new LoadTestRunner((id, timeoutMs) => {
    const execution = interceptor.execute({
      ...cloneDeep(template),
      ...(next?{content:{kind:"json" as const,content:next(),mediaType:"application/json"}}:{}),
      id,
      meta: {
        ...template.meta,
        options: {
          ...template.meta?.options,
          timeout: timeoutMs,
          cache: "no-store",
        },
      },
    })
    return {
      cancel: execution.cancel,
      response: execution.response.then((result) => {
        if (E.isLeft(result)) {
          if (result.left === "cancellation") throw new Error("Load test cancelled")
          const error = result.left.error
          if (error.kind === "timeout")
            throw new LoadTestTimeoutError("Request timed out")
          const status = localRelayStatus(error)
          if (status === 429 || status === 503) throw new LoadTestServiceLimitError(status)
          throw new Error("Network request failed")
        }
        const response = result.right
        return {
          status: response.status,
          durationMs: response.meta.timing.end - response.meta.timing.start,
          bytes: response.body?.body?.byteLength ?? 0,
        }
      }),
    }
  })
  return { runner, target: target.origin, method: snapshot.method }
}
