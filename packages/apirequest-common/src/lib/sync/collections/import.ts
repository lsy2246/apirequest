import { generateUniqueRefId, HoppCollection } from "@apirequest/data";
import { CollectionDataProps } from "~/helpers/backend/helpers";
import { stripClientLocalValuesForWire } from "~/helpers/clientLocalVariables";

export function translateToPersonalCollectionFormat(x: HoppCollection) {
  const refId = x._ref_id ?? generateUniqueRefId("coll")

  const folders: HoppCollection[] = (x.folders ?? []).map(
    translateToPersonalCollectionFormat
  )

  const data: CollectionDataProps = {
    auth: x.auth,
    headers: x.headers,
    variables: stripClientLocalValuesForWire(x.variables ?? []),
    // Lives inside `data` so it round-trips the backend — the top-level
    // `_ref_id` on the wire is dropped, only `data._ref_id` is echoed back.
    _ref_id: refId,
    description: x.description ?? null,
    preRequestScript: x.preRequestScript ?? "",
    testScript: x.testScript ?? "",
    shareCaseVariables: x.shareCaseVariables,
  }

  return {
    ...x,
    _ref_id: refId,
    variables: data.variables,
    folders,
    data,
  }
}
