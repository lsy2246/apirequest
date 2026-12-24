import { getService } from "~/modules/dioc"
import { WorkspaceTabsService } from "~/services/tab/workspace-tabs"
import type { HoppRequestDocument } from "~/helpers/tab/document"
import { savedRequest } from "~/helpers/tab/saved-request"
import { cascadeParentCollectionForProperties } from "~/newstore/collections"
import type { Router } from "vue-router"
import { getDefaultRESTRequest } from "~/helpers/rest/default"
import type { RequestSnapshot } from "@apirequest/data"
import { replayDraft } from "~/helpers/request-cases/conversions"

export async function loadTarget(id: string): Promise<HoppRequestDocument> {
  const { request, location } = await savedRequest(id)
  if (!("endpoint" in request)) throw new Error("请选择 HTTP 接口")
  return {
    type: "request",
    isDirty: false,
    request,
    saveContext: {
      originLocation: "user-collection",
      ...location,
      requestRefID: request._ref_id,
    },
    inheritedProperties: cascadeParentCollectionForProperties(
      location.folderPath,
      "rest",
      true
    ),
  }
}

export async function openTarget(
  router: Router,
  doc: HoppRequestDocument,
  caseID?: string
) {
  if (caseID) {
    doc.caseIntent = caseID
    doc.requestModePreference = "cases"
  }
  getService(WorkspaceTabsService).createNewTab(doc)
  await router.push("/")
}

export function replayDocument(
  name: string,
  snapshot: RequestSnapshot
): HoppRequestDocument {
  // 已解析的报告请求独立打开，避免重复继承目录脚本和鉴权头，也保护原有未保存标签。
  const request = { ...getDefaultRESTRequest(), name }
  const notice = ["已恢复执行快照。发送前核对环境、凭据、任务 ID 和前置步骤。"]
  if (snapshot.body?.kind === "binary" || snapshot.body?.kind === "form")
    notice.push("文件需重新选择。")
  if (snapshot.body && "truncated" in snapshot.body && snapshot.body.truncated)
    notice.push("原正文已截断，请补齐正文。")
  if (JSON.stringify(snapshot).includes("••••••"))
    notice.push("请补齐被隐藏的值，含隐藏值的参数和请求头已停用。")
  return {
    type: "request",
    request,
    isDirty: false,
    requestModePreference: "debug",
    debugRequest: replayDraft(request, snapshot),
    replayNotice: notice.join(" "),
  }
}
