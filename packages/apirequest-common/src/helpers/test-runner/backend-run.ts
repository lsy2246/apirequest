import { v4 as uuidV4 } from "uuid"
import type { HoppCollection } from "@apirequest/data"
import type { TestRunnerConfig } from "~/helpers/tab/document"
import { captureInitialEnvironmentState } from "~/helpers/RequestRunner"
import { workbenchMcpAPI } from "~/helpers/workbench-mcp"
import { datasetRowToTempVars } from "~/helpers/runner/dataset"

type ExecutionTree = {
  id: string
  name: string
  data: string
  folders: ExecutionTree[]
  requests: HoppCollection["requests"]
}

function executionTree(collection: HoppCollection): ExecutionTree {
  const { id, name, folders, requests, ...properties } = collection
  return {
    id: id ?? name,
    name,
    data: JSON.stringify(properties),
    folders: folders.map(executionTree),
    requests,
  }
}

export function submitBackendRun(
  collection: HoppCollection,
  options: TestRunnerConfig,
  environment = captureInitialEnvironmentState(),
  signal?: AbortSignal
) {
  const { dataset, ...config } = options
  const requestID = uuidV4()
  const environmentID = environment.initialEnvID
  return workbenchMcpAPI<{ id: string; status: string }>(
    "automation/runs",
    {
      requestID,
      planID: "run:" + (collection.id ?? requestID),
      execution: {
        collection: executionTree(collection),
        environmentID: environmentID ?? null,
        envs: {
          global: environment.initialEnvs.global,
          selected: environment.initialEnvs.selected,
        },
        config: { ...config, iterations: dataset?.rows.length || config.iterations },
        iterationData: dataset?.rows.map(datasetRowToTempVars),
      },
    },
    signal
  )
}
