import type { AssertionResult, AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem } from "./api";

export type ExtractorSource = "json_path" | "header" | "regex";

export interface ResponseExtractor {
  id: string;
  enabled: boolean;
  name: string;
  source: ExtractorSource;
  expression: string;
  targetVar: string;
  secret: boolean;
}

export interface ExtractedVarResult {
  extractorId: string;
  name: string;
  targetVar: string;
  source: ExtractorSource;
  expression: string;
  value: string | null;
  secret: boolean;
  matched: boolean;
  error: string | null;
}

export interface CollectionRunRequest {
  collectionId: string;
  collectionName?: string;
  requests?: HttpRequestSpec[];
  selectedRequestIds?: string[];
  envVariables?: EnvVariable[];
  delayMs: number;
  stopOnFailure: boolean;
  persistExtractedVars: boolean;
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
}

export interface CollectionRunProgress {
  runId: string;
  stepIndex: number;
  totalSteps: number;
  requestName: string;
  passed: boolean;
  status: number | null;
  durationMs: number;
}

export interface CollectionRunStepResult {
  stepIndex: number;
  requestId: string;
  requestName: string;
  method: string;
  resolvedUrl: string;
  status: number | null;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  passed: boolean;
  error: string | null;
  assertions: AssertionResult[];
  extractedVars: ExtractedVarResult[];
  responsePreview: string;
}

export interface CollectionRunReport {
  runId: string;
  collectionId: string;
  collectionName: string;
  cancelled: boolean;
  totalSteps: number;
  executedSteps: number;
  passedSteps: number;
  failedSteps: number;
  totalAssertions: number;
  passedAssertions: number;
  totalDurationMs: number;
  steps: CollectionRunStepResult[];
  finalVars: EnvVariable[];
  markdownReport: string;
  junitXml: string;
}

export type ExportFormat = "markdown" | "postman_v21" | "open_api30" | "http_file";

export interface ExportSpecResult {
  format: ExportFormat;
  suggestedFilename: string;
  mimeType: string;
  content: string;
}
