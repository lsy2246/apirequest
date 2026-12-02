import type {
  WorkbenchReport,
  WorkbenchReportStep,
} from "~/composables/workbenchReports"
import type { HoppTestResult } from "~/helpers/types/HoppTestResult"

const HIDDEN = "••••••"

function redactTestResults(result: HoppTestResult): HoppTestResult {
  const redact = <
    T extends {
      currentValue: string
      initialValue?: string
      previousValue?: string
    },
  >(
    variable: T
  ): T => ({
    ...variable,
    currentValue: HIDDEN,
    ...(variable.initialValue !== undefined ? { initialValue: HIDDEN } : {}),
    ...(variable.previousValue !== undefined ? { previousValue: HIDDEN } : {}),
  })
  const redactGroup = (group: HoppTestResult["envDiff"]["global"]) => ({
    additions: group.additions.map(redact),
    updations: group.updations.map(redact),
    deletions: group.deletions.map(redact),
  })
  return {
    ...result,
    envDiff: {
      global: redactGroup(result.envDiff.global),
      selected: redactGroup(result.envDiff.selected),
    },
  }
}

function hasVisibleEnvironmentValue(step: WorkbenchReportStep) {
  const diff = step.testResults?.envDiff
  if (!diff) return false
  return [diff.global, diff.selected].some((group) =>
    [group.additions, group.updations, group.deletions].some((variables) =>
      variables.some(
        (variable) =>
          variable.currentValue !== HIDDEN ||
          ("initialValue" in variable && variable.initialValue !== HIDDEN) ||
          ("previousValue" in variable && variable.previousValue !== HIDDEN)
      )
    )
  )
}

/** Preserve variable names and change types while removing their values from saved reports. */
export function redactReportEnvironmentValues(
  report: WorkbenchReport
): WorkbenchReport {
  if (!report.steps?.some(hasVisibleEnvironmentValue)) return report
  return {
    ...report,
    steps: report.steps.map((step) =>
      step.testResults && hasVisibleEnvironmentValue(step)
        ? { ...step, testResults: redactTestResults(step.testResults) }
        : step
    ),
  }
}
