import {
  exportAutomationReport,
  workbenchLimit,
  scheduleDeadline,
  getAutomationConfig,
  makeCollection,
  emptyAutomationPlan,
  HoppRESTRequest,
  validateLoadTestConfig,
  type ActionCall,
  type LoadTestReport,
  type LoadTestRunner,
} from "@apirequest/data"
import { v4 as uuid } from "uuid"
import { cloneDeep } from "lodash-es"
import { getService } from "~/modules/dioc"
import { useWorkbenchReports } from "~/composables/workbenchReports"
import { useWorkbenchRequestCases } from "~/composables/workbenchRequestCases"
import { TestRunnerService } from "~/services/test-runner/test-runner.service"
import { KernelInterceptorService } from "~/services/kernel-interceptor.service"
import type { HoppTestRunnerDocument } from "./tab/document"
import type { HoppTab } from "~/services/tab"
import { startRunnerTab, resumeRecordedRun } from "./test-runner/recorded-run"
import { configurations } from "./native-workbench-config"
import { prepareLoadTest } from "./load-test/prepare"
import { captureInitialEnvironmentState } from "./RequestRunner"
import { restCollectionStore } from "~/newstore/collections"
import { selectAutomationRequests } from "./request-cases/automation"
import { remoteCollectionLocation } from "./remote-collections"

type LoadJob = {
  runner: LoadTestRunner
  status: string
  load?: LoadTestReport
  error?: string
}
export function activeRetentionTask(id: string) {
  const run = runs.get(id)
  return (
    loads.get(id)?.status === "running" ||
    !!(
      run &&
      ["running", "paused", "pausing", "idle"].includes(run.document.status)
    )
  )
}

const loads = new Map<string, LoadJob>()
const runs = new Map<string, HoppTab<HoppTestRunnerDocument>>()

export async function executeNativeRun({ action, params: p }: ActionCall) {
  const { reports, ready, add, remove } = useWorkbenchReports()
  await ready
  const { id } = p
  if (action === "load_report.remove" || action === "automation_report.remove") {
    const kind = action === "load_report.remove" ? "load" : "automation"
    const report = reports.value.find((item) => item.id === id && item.kind === kind)
    if (!report) throw new Error("Report not found")
    await remove(id)
    return { id, deleted: true }
  }
  if (action === "automation_report.export") {
    const report = reports.value.find((item) => item.id === id && item.kind === "automation")
    if (!report) throw new Error("Report not found")
    return exportAutomationReport(report)
  }
  if (action === "load_test.start" || action === "load_test.run") {
    let { name, request, config } = p
    let inherited
    let environmentID: string | undefined
    if (action === "load_test.run") {
      const plan = (await configurations("load_test")).find((row) => row.id === p.planId)?.data
      if (!plan) throw new Error("Load plan not found")
      const saved = (await configurations("request")).find((row) => row.id === plan.requestID)?.data
      if (!saved || saved.protocol !== "rest") throw new Error("Load request not found")
      const folder = remoteCollectionLocation({ id: String(saved.collectionID), _ref_id: String(saved.collectionID) })
      if (!folder) throw new Error("Collection not found")
      const { cascadeParentCollectionForProperties } = await import("~/newstore/collections")
      inherited = cascadeParentCollectionForProperties(folder.path, "rest", true)
      request = saved
      name = plan.name
      config = plan.config
      environmentID = String(plan.environmentID ?? "")
    }
    validateLoadTestConfig(config)
    const { runner } = await prepareLoadTest(HoppRESTRequest.parse(request), inherited, getService(KernelInterceptorService), environmentID)
    if (!runner) throw new Error("Native load runner unavailable")
    const taskId = "load:" + uuid()
    const job: LoadJob = { runner, status: "running" }
    loads.set(taskId, job)
    void runner
      .run(config, (load) => {
        job.load = load
      })
      .then(async (load) => {
        job.load = load
        job.status = load.state
        await add({
          id: load.id,
          kind: "load",
          name,
          createdAt: load.startedAt,
          load,
          summary: { completed: load.completed, failed: load.failed, elapsedMs: load.elapsedMs },
        })
      })
      .catch((error) => {
        job.status = "failed"
        job.error = String(error)
      })
      .finally(() => {
        scheduleDeadline(workbenchLimit("taskResultMinutes") * 60000, () => loads.delete(taskId))
      })
    return { taskId, status: job.status }
  }
  if (action === "load_test.stop" || action === "load_test.status") {
    const job = loads.get(id)
    if (!job) throw new Error("Unknown load task")
    if (action === "load_test.stop") job.runner.stop()
    return { id, status: job.status, load: job.load, error: job.error }
  }
  if (action === "automation.run") {
    if (p.execution) throw new Error("Desktop runs use saved plans")
    const plan = (await configurations("automation")).find((entry) => entry.id === p.planId)?.data
    if (!plan) throw new Error("Automation plan not found")
    const config = getAutomationConfig(plan.config as Parameters<typeof getAutomationConfig>[0])
    if (emptyAutomationPlan({config})) throw new Error("No test cases selected")
    const collectionID = String(plan.collectionID)
    const entry = remoteCollectionLocation({ id: collectionID, _ref_id: collectionID })
    const selected = config.selectedRequestIDs
    if (!entry && !selected) throw new Error("Automation collection not found")
    const collection = cloneDeep(selected ? makeCollection({
      name: String(plan.name), description: null, _ref_id: "automation-selection",
      folders: selectAutomationRequests(restCollectionStore.value.state, selected),
      requests: [], headers: [], variables: [],
      auth: { authType: "none", authActive: false },
      preRequestScript: "", testScript: "",
    }) : entry!.collection)
    if (config.selectedCaseIDs) config.requestCases = cloneDeep(await useWorkbenchRequestCases().loadAll())
    if (!selected && plan.requestID) config.selectedRequestIDs = [String(plan.requestID)]
    const environment = captureInitialEnvironmentState(
      String((p.environmentId === undefined ? plan.environmentID : p.environmentId) ?? "")
    )
    if ((p.environmentId === undefined ? plan.environmentID : p.environmentId) && !environment.initialEnvID)
      throw new Error("Automation environment not found")
    // The runner accepts a document handle. Keep it out of the editor's tab store.
    const tab: HoppTab<HoppTestRunnerDocument> = {
      id: uuid(),
      document: {
        type: "test-runner",
        collection,
        collectionType: "my-collections",
        collectionID: collection._ref_id ?? collectionID,
        config,
        status: "idle",
        request: null,
        isDirty: false,
        testRunnerMeta: {
          completedRequests: 0,
          totalRequests: 0,
          totalTime: 0,
          failedTests: 0,
          passedTests: 0,
          totalTests: 0,
        },
      },
    }
    runs.set(tab.id, tab)
    void startRunnerTab(tab, p.planId, environment)
      .catch((error) => {
        tab.document.status = "error"
        tab.document.runError = String(error)
      })
      .finally(() => {
        scheduleDeadline(workbenchLimit("taskResultMinutes") * 60000, () => runs.delete(tab.id))
      })
    return { id: tab.id, taskId: tab.id, status: tab.document.status }
  }
  if (action === "automation.runs")
    return [...runs.values()].map((tab) => ({
      id: tab.id,
      status: tab.document.status,
      meta: tab.document.testRunnerMeta,
    }))
  const tab = runs.get(id)
  const report = reports.value.find(
    (item) => item.kind === "automation" && (item.id === id || item.runTabID === id)
  )
  if (!tab && !report) throw new Error("Unknown automation task")
  const runner = getService(TestRunnerService)
  if (action === "automation.pause" && !runner.pauseRun(id)) throw new Error("Cannot pause this run")
  if (action === "automation.stop" && !runner.stopRun(id)) throw new Error("Cannot stop this run")
  if (action === "automation.resume" && !runner.resumeRun(id)) {
    if (!report) throw new Error("Run recovery is unavailable")
    await resumeRecordedRun(report, p.choice, tab)
  }
  return {
    id,
    status: tab?.document.status ?? report?.automation?.status,
    meta: tab?.document.testRunnerMeta,
    error: tab?.document.runError,
    report,
  }
}
