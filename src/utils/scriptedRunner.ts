import * as api from "../services/tauriBridge";
import type {
  AuthConfig,
  CollectionRunProgress,
  CollectionRunReport,
  CollectionRunStepResult,
  EnvVariable,
  HttpRequestSpec,
  KeyValueItem,
} from "../types/api";
import { runPostResponseScriptAsync, runPreRequestScriptAsync } from "./asyncScriptRunner";
import { interpolateTemplate, redactSecrets } from "./interpolation";

function applyUpdatesToVars(
  vars: EnvVariable[],
  updates: { key: string; value: string | null }[]
): EnvVariable[] {
  let next = structuredClone(vars);
  for (const u of updates) {
    const k = u.key.trim();
    if (!k) continue;
    if (u.value === null) next = next.filter((v) => v.key.trim() !== k);
    else {
      const ex = next.find((v) => v.key.trim() === k);
      if (ex) { ex.value = u.value; ex.enabled = true; }
      else next.push({ key: k, value: u.value, secret: false, enabled: true });
    }
  }
  return next;
}

function iterationDataToVars(data?: Record<string, string>): EnvVariable[] {
  if (!data) return [];
  return Object.entries(data)
    .filter(([k]) => k.trim().length > 0)
    .map(([key, value]) => ({ key: key.trim(), value: String(value ?? ""), secret: false, enabled: true }));
}

/** Runs a collection step-by-step when requests use Pre-request or Post-response scripts. */
export async function runScriptedCollection(params: {
  collectionId: string;
  collectionName: string;
  requests: HttpRequestSpec[];
  selectedRequestIds: string[];
  envVariables: EnvVariable[];
  globalVars: EnvVariable[];
  collectionVariables?: EnvVariable[];
  iterationData?: Record<string, string>;
  delayMs: number;
  stopOnFailure: boolean;
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
  isCancelled: () => boolean;
  onProgress: (p: CollectionRunProgress) => void;
}): Promise<CollectionRunReport> {
  const allowed = new Set(params.selectedRequestIds);
  const selected =
    allowed.size > 0 ? params.requests.filter((r) => allowed.has(r.id)) : params.requests;
  const runId = `script-run-${Date.now()}`;
  let runVars = structuredClone(params.envVariables);
  let globVars = structuredClone(params.globalVars);
  let colVars = structuredClone(params.collectionVariables ?? []);
  const iterVars = iterationDataToVars(params.iterationData);
  const steps: CollectionRunStepResult[] = [];
  const started = performance.now();
  const maxSteps = Math.max(selected.length * 10, 50);

  let cursor = 0;
  let execCount = 0;

  while (cursor >= 0 && cursor < selected.length && execCount < maxSteps) {
    if (params.isCancelled()) break;
    const rawSpec = selected[cursor]!;
    const stepIndex = execCount;
    execCount += 1;

    const scriptOpts = {
      collectionVars: colVars,
      ...(params.iterationData ? { iterationData: params.iterationData } : {}),
    };
    const pre = await runPreRequestScriptAsync(
      rawSpec.preRequestScript ?? "",
      rawSpec,
      runVars,
      globVars,
      scriptOpts
    );
    runVars = applyUpdatesToVars(runVars, pre.envUpdates);
    globVars = applyUpdatesToVars(globVars, pre.globalUpdates);
    colVars = applyUpdatesToVars(colVars, pre.collectionUpdates ?? []);

    let nextTarget: string | null | undefined = pre.nextRequest;
    const stepStart = performance.now();
    try {
      const resp = await api.sendHttpRequest(
        pre.request,
        [...globVars, ...colVars, ...runVars, ...iterVars],
        params.collectionAuth ?? null,
        params.collectionHeaders ?? null
      );
      for (const ext of resp.extractedVars ?? []) {
        if (ext.matched && ext.value !== null && ext.targetVar.trim()) {
          runVars = applyUpdatesToVars(runVars, [{ key: ext.targetVar.trim(), value: ext.value }]);
        }
      }
      const post = await runPostResponseScriptAsync(
        rawSpec.postResponseScript ?? "",
        pre.request,
        resp,
        runVars,
        globVars,
        {
          collectionVars: colVars,
          ...(params.iterationData ? { iterationData: params.iterationData } : {}),
        }
      );
      runVars = applyUpdatesToVars(runVars, post.envUpdates);
      globVars = applyUpdatesToVars(globVars, post.globalUpdates);
      colVars = applyUpdatesToVars(colVars, post.collectionUpdates ?? []);
      if (post.nextRequest !== undefined) nextTarget = post.nextRequest;

      const scriptAssertions = post.tests.map((t, idx) => ({
        ruleId: `script-${stepIndex}-${idx}`,
        kind: "body_contains" as const,
        target: t.name,
        expected: "pass",
        actual: t.passed ? "pass" : (t.error ?? "fail"),
        passed: t.passed,
      }));
      const allAssertions = [...resp.assertions, ...scriptAssertions];
      const passed =
        !pre.error &&
        !post.error &&
        (allAssertions.length === 0 ? resp.status < 400 : allAssertions.every((a) => a.passed));

      const step: CollectionRunStepResult = {
        stepIndex,
        requestId: rawSpec.id,
        requestName: rawSpec.name,
        method: pre.request.method,
        resolvedUrl: redactSecrets(resp.finalUrl, runVars),
        status: resp.status,
        statusText: resp.statusText,
        durationMs: resp.durationMs,
        sizeBytes: resp.sizeBytes,
        passed,
        error: pre.error ?? post.error ?? null,
        assertions: allAssertions,
        extractedVars: resp.extractedVars ?? [],
        responsePreview: redactSecrets(resp.body.slice(0, 600), runVars),
      };
      steps.push(step);
      params.onProgress({
        runId, stepIndex, totalSteps: selected.length, requestName: step.requestName,
        passed: step.passed, status: step.status, durationMs: step.durationMs,
      });
      if (params.stopOnFailure && !passed) break;
    } catch (err) {
      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
      const step: CollectionRunStepResult = {
        stepIndex,
        requestId: rawSpec.id,
        requestName: rawSpec.name,
        method: pre.request.method,
        resolvedUrl: redactSecrets(interpolateTemplate(pre.request.url, runVars), runVars),
        status: null,
        statusText: "",
        durationMs,
        sizeBytes: 0,
        passed: false,
        error: api.extractErrorMessage(err),
        assertions: [],
        extractedVars: [],
        responsePreview: "",
      };
      steps.push(step);
      params.onProgress({
        runId, stepIndex, totalSteps: selected.length, requestName: step.requestName,
        passed: false, status: null, durationMs,
      });
      if (params.stopOnFailure) break;
    }

    if (nextTarget === null) {
      break;
    } else if (typeof nextTarget === "string") {
      const jumpIdx = selected.findIndex((r) => r.id === nextTarget || r.name === nextTarget);
      if (jumpIdx < 0) break;
      cursor = jumpIdx;
    } else {
      cursor += 1;
    }

    if (params.delayMs > 0 && cursor < selected.length && execCount < maxSteps && !params.isCancelled()) {
      await new Promise((r) => setTimeout(r, Math.min(params.delayMs, 30000)));
    }
  }

  const passedSteps = steps.filter((s) => s.passed).length;
  const failedSteps = steps.length - passedSteps;
  const totalAssertions = steps.reduce((a, s) => a + s.assertions.length, 0);
  const passedAssertions = steps.reduce((a, s) => a + s.assertions.filter((x) => x.passed).length, 0);
  const totalDurationMs = Math.max(1, Math.round(performance.now() - started));
  const mdRows = steps
    .map((s) => `| ${s.stepIndex + 1} | \`${s.method}\` | ${s.requestName} | \`${s.status ?? "ERR"}\` | ${s.durationMs} ms | **${s.passed ? "PASS" : "FAIL"}** |`)
    .join("\n");
  const markdownReport = `# ApiForge Collection Run Report — ${params.collectionName}\n\n- **Steps**: ${passedSteps}/${selected.length} passed\n\n| # | Method | Name | Status | Latency | Result |\n|---|--------|------|--------|---------|--------|\n${mdRows}\n`;
  const junitXml = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ApiForge" tests="${selected.length}" failures="${failedSteps}">\n  <testsuite name="${params.collectionName}" tests="${steps.length}" failures="${failedSteps}" />\n</testsuites>\n`;

  return {
    runId,
    collectionId: params.collectionId,
    collectionName: params.collectionName,
    cancelled: params.isCancelled(),
    totalSteps: selected.length,
    executedSteps: steps.length,
    passedSteps,
    failedSteps,
    totalAssertions,
    passedAssertions,
    totalDurationMs,
    steps,
    finalVars: runVars,
    finalCollectionVars: colVars,
    markdownReport,
    junitXml,
  };
}
