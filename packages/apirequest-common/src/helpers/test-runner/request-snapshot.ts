import { snapshotRequest, type Environment } from "@apirequest/data"
import type { EffectiveHoppRESTRequest } from "../utils/EffectiveURL"

export function snapshotRESTRequest(
  request: EffectiveHoppRESTRequest,
  variables: Environment["variables"]
) {
  return snapshotRequest(
    {
      method: request.method,
      url: request.effectiveFinalURL,
      headers: request.effectiveFinalHeaders,
      query: request.effectiveFinalParams,
      body: request.effectiveFinalBody,
      mediaType: request.body.contentType,
      auth: request.auth,
    },
    variables
  )
}
