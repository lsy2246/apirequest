import * as TE from "fp-ts/TaskEither";
import * as T from "fp-ts/Task";
import * as O from "fp-ts/Option";
import { pipe } from "fp-ts/function";

import { Method, RelayRequest, ContentType } from "@apirequest/kernel";
import { EffectiveHoppRESTRequest } from "~/helpers/utils/EffectiveURL";

import { transformContent } from "~/helpers/kernel/common";
import { preProcessRelayRequest } from "~/helpers/functional/process-request";
import { queryEncodingEnabled } from "~/helpers/rest/request-settings";
import { filterActiveToRecord, filterActiveParams } from "~/helpers/functional/filter-active";

export const RESTRequest = {
  async toRequest(request: EffectiveHoppRESTRequest): Promise<RelayRequest> {
    const content = await pipe(
      transformContent(request),
      TE.getOrElse(() => T.of<O.Option<ContentType>>(O.none)),
      T.map(O.toUndefined)
    )()

    const headers = filterActiveToRecord(request.effectiveFinalHeaders)
    const params = filterActiveParams(request.effectiveFinalParams)

    return preProcessRelayRequest(
      {
        id: Date.now(),
        url: request.effectiveFinalURL,
        method: request.method.toUpperCase() as Method,
        version: "HTTP/1.1",
        headers,
        params,
        content,
      },
      queryEncodingEnabled(request) ? "enable" : "disable"
    )
  },
}
