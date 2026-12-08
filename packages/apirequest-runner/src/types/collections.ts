import { HoppCollection } from "@apirequest/data";
import { HoppEnvPair, HoppEnvs, RequestReport } from "./request";

export type CollectionRunnerParam = {
  requestCases?: import("@apirequest/data").CaseMap;
  selectedCaseIDs?: string[];
  selectedRequestIDs?: string[];
  casesOnly?: boolean;
  caseEnvironments?: Record<string, HoppEnvs["selected"]>;
  executeCaseScripts?: boolean;
  collections: HoppCollection[];
  envs: HoppEnvs;
  resolveSecretsFromProcess?: boolean;
  delay?: number;
  iterationData?: IterationDataItem[][];
  iterationCount?: number;

  stopOnError?: boolean;
  foldersFirst?: boolean;
  keepVariableValues?: boolean;
  resumeResults?: RequestReport[];
  initialEnvs?: HoppEnvs;
  scopedEnvs?: Record<string, HoppEnvs>;
  beforeRequest?: (entry?: {
    name: string;
    iteration: number;
  }) => Promise<void>;
  onRequestComplete?: (report: RequestReport) => void | Promise<void>;
};

export type HoppCollectionFileExt = "json";

// Indicates the shape each iteration data entry gets transformed into
export type IterationDataItem = Extract<HoppEnvPair, { value: string }>;
