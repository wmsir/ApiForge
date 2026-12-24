import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  CollectionFile,
  CollectionRunProgress,
  CollectionRunReport,
  CollectionRunRequest,
  CollectionRunStepResult,
  EnvVariable,
  ExportFormat,
  ExportSpecResult,
  MockServerStatus,
  OAuth2TokenRequest,
  OAuth2TokenResponse,
  StoredCookie,
} from "../types/api";
import { interpolateRequestSpec, redactSecrets, SECRET_MASK } from "../utils/interpolation";
import { evaluateJsonPath } from "../utils/jsonPath";
import * as fb from "./fallbackMock";
import {
  isDesktopOrHarmonyRuntime,
  isOhosRuntime,
  isTauriRuntime,
  ohosInvoke,
  ohosListen,
  ohosPickFiles,
  ohosSaveText,
} from "./ohosBridge";

function invokeNative<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return isTauriRuntime() ? invoke<T>(cmd, args) : ohosInvoke<T>(cmd, args);
}

export async function cancelHttpRequest(requestId: string): Promise<boolean> {
  if (!isDesktopOrHarmonyRuntime()) return true;
  return invokeNative<boolean>("cancel_http_request", { requestId });
}

export async function runCollection(request: CollectionRunRequest): Promise<CollectionRunReport> {
  if (!isDesktopOrHarmonyRuntime()) return previewRunCollection(request);
  return invokeNative<CollectionRunReport>("run_collection", { request });
}

export async function cancelCollectionRun(runId?: string): Promise<boolean> {
  if (!isDesktopOrHarmonyRuntime()) return true;
  return invokeNative<boolean>("cancel_collection_run", { runId: runId ?? null });
}

export async function subscribeRunnerProgress(
  handler: (progress: CollectionRunProgress) => void
): Promise<() => void> {
  if (isTauriRuntime()) {
    return listen<CollectionRunProgress>("apiforge://runner-progress", (ev) => handler(ev.payload));
  }
  if (isOhosRuntime()) {
    return ohosListen<CollectionRunProgress>("apiforge://runner-progress", handler);
  }
  return () => {};
}

export async function exportCollectionSpec(
  collectionId: string,
  format: ExportFormat,
  maskSecrets: boolean,
  fallbackCollection?: CollectionFile
): Promise<ExportSpecResult> {
  if (!isDesktopOrHarmonyRuntime()) {
    return previewExportCollection(collectionId, format, maskSecrets, fallbackCollection);
  }
  return invokeNative<ExportSpecResult>("export_collection_spec", {
    collectionId,
    format,
    maskSecrets,
  });
}

export async function saveTextWithDialog(
  suggestedFilename: string,
  content: string
): Promise<string | null> {
  if (isTauriRuntime()) {
    const picked = await save({ defaultPath: suggestedFilename });
    if (!picked) return null;
    return invoke<string>("save_exported_spec", { filePath: picked, content });
  }
  if (isOhosRuntime()) {
    return ohosSaveText(suggestedFilename, content);
  }
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedFilename;
  a.click();
  URL.revokeObjectURL(url);
  return suggestedFilename;
}

export async function pickLocalFile(): Promise<string | null> {
  if (isTauriRuntime()) {
    const selected = await open({ multiple: false });
    return typeof selected === "string" ? selected : null;
  }
  if (isOhosRuntime()) {
    const paths = await ohosPickFiles({ multiple: false });
    return paths[0] ?? null;
  }
  return null;
}

export async function listCookies(): Promise<StoredCookie[]> {
  if (!isDesktopOrHarmonyRuntime()) return fb.previewListCookies();
  return invokeNative<StoredCookie[]>("list_cookies");
}

export async function upsertCookie(cookie: StoredCookie): Promise<StoredCookie[]> {
  if (!isDesktopOrHarmonyRuntime()) return fb.previewUpsertCookie(cookie);
  const res = await invokeNative<unknown>("upsert_cookie", { cookie });
  return Array.isArray(res) ? (res as StoredCookie[]) : listCookies();
}

export async function deleteCookie(id: string): Promise<StoredCookie[]> {
  if (!isDesktopOrHarmonyRuntime()) return fb.previewDeleteCookie(id);
  const res = await invokeNative<unknown>("delete_cookie", { id });
  return Array.isArray(res) ? (res as StoredCookie[]) : listCookies();
}

export async function clearCookies(): Promise<StoredCookie[]> {
  if (!isDesktopOrHarmonyRuntime()) return fb.previewClearCookies();
  const res = await invokeNative<unknown>("clear_cookies");
  return Array.isArray(res) ? (res as StoredCookie[]) : listCookies();
}

export async function mockGenerateFromCollection(collectionId: string): Promise<MockServerStatus> {
  if (!isDesktopOrHarmonyRuntime()) return fb.previewMockGenerateFromCollection(collectionId);
  return invokeNative<MockServerStatus>("mock_generate_from_collection", { collectionId });
}

export async function fetchOAuth2Token(
  request: OAuth2TokenRequest
): Promise<OAuth2TokenResponse> {
  if (!isDesktopOrHarmonyRuntime()) {
    return {
      accessToken: `preview_oauth2_${Date.now().toString(36)}`,
      tokenType: "Bearer",
      expiresIn: 3600,
      scope: request.scope.trim() || null,
    };
  }
  return invokeNative<OAuth2TokenResponse>("fetch_oauth2_token", { request });
}

async function previewRunCollection(req: CollectionRunRequest): Promise<CollectionRunReport> {
  const snap = fb.previewSnapshot();
  const col = snap.collections.find((c) => c.id === req.collectionId);
  const allReqs = req.requests && req.requests.length > 0 ? req.requests : (col?.requests ?? []);
  const selected =
    req.selectedRequestIds && req.selectedRequestIds.length > 0
      ? allReqs.filter((r) => req.selectedRequestIds?.includes(r.id))
      : allReqs;

  const runVars: EnvVariable[] = structuredClone(req.envVariables ?? []);
  const steps: CollectionRunStepResult[] = [];
  const started = performance.now();

  for (let i = 0; i < selected.length; i++) {
    const spec = selected[i];
    if (!spec) continue;
    const resolved = interpolateRequestSpec(spec, runVars);
    const resp = await fb.previewSendHttp(
      spec,
      runVars,
      req.collectionAuth ?? col?.auth ?? null,
      req.collectionHeaders ?? col?.headers ?? null
    );
    const extracted = (spec.extractors ?? [])
      .filter((e) => e.enabled && e.expression.trim())
      .map((e) => {
        let val: string | null = null;
        if (e.source === "json_path") {
          try {
            const res = evaluateJsonPath(JSON.parse(resp.body), e.expression);
            if (res.ok && res.matches.length > 0) {
              val =
                typeof res.matches[0] === "string"
                  ? res.matches[0]
                  : JSON.stringify(res.matches[0]);
            }
          } catch {
            val = null;
          }
        } else if (e.source === "header") {
          val =
            resp.headers.find((h) => h.key.toLowerCase() === e.expression.trim().toLowerCase())
              ?.value ?? null;
        }
        if (val !== null && e.targetVar.trim()) {
          const existing = runVars.find((v) => v.key === e.targetVar.trim());
          if (existing) existing.value = val;
          else runVars.push({ key: e.targetVar.trim(), value: val, secret: e.secret, enabled: true });
        }
        return {
          extractorId: e.id,
          name: e.name || e.targetVar,
          targetVar: e.targetVar,
          source: e.source,
          expression: e.expression,
          value: e.secret && val !== null ? SECRET_MASK : val,
          secret: e.secret,
          matched: val !== null,
          error: null,
        };
      });

    const passed =
      resp.assertions.length === 0 ? resp.status < 400 : resp.assertions.every((a) => a.passed);
    steps.push({
      stepIndex: i,
      requestId: spec.id,
      requestName: spec.name,
      method: spec.method,
      resolvedUrl: redactSecrets(resolved.url, runVars),
      status: resp.status,
      statusText: resp.statusText,
      durationMs: resp.durationMs,
      sizeBytes: resp.sizeBytes,
      passed,
      error: null,
      assertions: resp.assertions,
      extractedVars: extracted,
      responsePreview: redactSecrets(resp.body.slice(0, 500), runVars),
    });
    if (req.stopOnFailure && !passed) break;
    if (req.delayMs > 0 && i + 1 < selected.length) {
      await new Promise((r) => setTimeout(r, Math.min(req.delayMs, 2000)));
    }
  }

  const passedSteps = steps.filter((s) => s.passed).length;
  const failedSteps = steps.length - passedSteps;
  const totalAssertions = steps.reduce((acc, s) => acc + s.assertions.length, 0);
  const passedAssertions = steps.reduce(
    (acc, s) => acc + s.assertions.filter((a) => a.passed).length,
    0
  );
  const totalDurationMs = Math.max(1, Math.round(performance.now() - started));
  const name = req.collectionName || col?.name || req.collectionId;

  const mdRows = steps
    .map(
      (s) =>
        `| ${s.stepIndex + 1} | \`${s.method}\` | ${s.requestName} | \`${s.status ?? "ERR"}\` | ${s.durationMs} ms | **${s.passed ? "PASS" : "FAIL"}** |`
    )
    .join("\n");
  const markdownReport = `# ApiForge Collection Run Report — ${name}\n\n- **Steps**: ${passedSteps}/${selected.length} passed\n\n| # | Method | Name | Status | Latency | Result |\n|---|--------|------|--------|---------|--------|\n${mdRows}\n`;
  const junitXml = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ApiForge" tests="${selected.length}" failures="${failedSteps}">\n  <testsuite name="${name}" tests="${steps.length}" failures="${failedSteps}" />\n</testsuites>\n`;

  return {
    runId: `preview-run-${Date.now()}`,
    collectionId: req.collectionId,
    collectionName: name,
    cancelled: false,
    totalSteps: selected.length,
    executedSteps: steps.length,
    passedSteps,
    failedSteps,
    totalAssertions,
    passedAssertions,
    totalDurationMs,
    steps,
    finalVars: runVars,
    markdownReport,
    junitXml,
  };
}

function previewExportCollection(
  collectionId: string,
  format: ExportFormat,
  maskSecrets: boolean,
  fallbackCollection?: CollectionFile
): ExportSpecResult {
  const snap = fb.previewSnapshot();
  const col =
    fallbackCollection ??
    snap.collections.find((c) => c.id === collectionId) ??
    snap.collections[0];
  const name = col?.name ?? "Collection";
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "collection";
  if (format === "postman_v21") {
    const content = JSON.stringify(
      {
        info: {
          _postman_id: col?.id ?? collectionId,
          name,
          schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
        },
        item: (col?.requests ?? []).map((r) => ({
          name: r.name,
          request: { method: r.method, url: { raw: r.url } },
        })),
      },
      null,
      2
    );
    return {
      format,
      suggestedFilename: `${stem}.postman_collection.json`,
      mimeType: "application/json",
      content,
    };
  }
  if (format === "open_api30") {
    const paths = (col?.requests ?? [])
      .map((r) => `  /${r.name.toLowerCase().replace(/\s+/g, "-")}:\n    ${r.method.toLowerCase()}:\n      summary: ${r.name}`)
      .join("\n");
    return {
      format,
      suggestedFilename: `${stem}.openapi.yaml`,
      mimeType: "application/yaml",
      content: `openapi: 3.0.3\ninfo:\n  title: ${name}\n  version: 1.0.0\npaths:\n${paths}\n`,
    };
  }
  if (format === "http_file") {
    const blocks = (col?.requests ?? []).map((r) => `### ${r.name}\n${r.method} ${r.url}\n`);
    return { format, suggestedFilename: `${stem}.http`, mimeType: "text/plain", content: `# ${name}\n\n${blocks.join("\n")}` };
  }
  const md = [
    `# ${name}`,
    "",
    `> Mask secrets: ${maskSecrets ? "ON" : "OFF"}`,
    "",
    ...(col?.requests ?? []).map((r, i) => `## ${i + 1}. ${r.name}\n\n\`\`\`http\n${r.method} ${r.url}\n\`\`\`\n`),
  ].join("\n");
  return {
    format,
    suggestedFilename: `${stem}.md`,
    mimeType: "text/markdown",
    content: md,
  };
}
