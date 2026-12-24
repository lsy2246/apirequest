import { cloneDeep } from "lodash-es"
import {
  ensureRemoteRequest,
  ensureRemoteRequestLocation,
} from "../remote-collections"
import {
  restCollectionStore,
  navigateToFolderWithIndexPath,
} from "~/newstore/collections"

// 通过稳定 ID 重新查找位置，防止目录移动后在错误的接口上保存。
export async function savedRequest(requestId: string) {
  const location =
    (await ensureRemoteRequestLocation({ id: requestId })) ??
    (await ensureRemoteRequestLocation({ _ref_id: requestId }))
  if (!location) throw new Error("Request not found in workspace")
  const folder = navigateToFolderWithIndexPath(
    restCollectionStore.value.state,
    location.folderPath.split("/").map(Number)
  )
  const saved = folder?.requests[location.requestIndex]
  if (!saved) throw new Error("Request moved or removed")
  const request = cloneDeep(await ensureRemoteRequest(saved))
  if (request.id !== requestId && request._ref_id !== requestId)
    throw new Error("Request changed location")
  return { request, location }
}
