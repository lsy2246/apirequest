import { encrypt } from 'src/utils';

export const automationReportKind = 'automation_report';

export function encodeAutomationSummary(report: Record<string, any>) {
  const {
    id,
    kind,
    name,
    trigger,
    planID,
    createdAt,
    updatedAt,
    environmentID,
    environmentName,
    summary,
    automation,
    recovery,
    errorDetails,
  } = report;
  return encrypt(
    JSON.stringify({
      id,
      kind,
      name,
      trigger,
      planID,
      createdAt,
      updatedAt,
      environmentID,
      environmentName,
      summary,
      automation,
      canResume: !!recovery,
      uncertainRequest: recovery?.inFlight,
      errorDetails: errorDetails?.slice(0, 10).map(({ code }) => ({ code })),
    }),
  );
}
