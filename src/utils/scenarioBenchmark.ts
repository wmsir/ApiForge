import { sendHttpRequest } from "../services/tauriBridge";
import type {
  AuthConfig, CollectionFile, EnvVariable, HttpRequestSpec, HttpResponseData, KeyValueItem,
} from "../types/api";
import type {
  ScenarioBucket, ScenarioRunConfig, ScenarioRunReport, ScenarioStage,
} from "../types/v050";
import { evaluateJsonPath } from "./jsonPath";

export interface ScenarioBenchmarkHooks {
  isCancelled?: () => boolean;
  onBucket?: (bucket: ScenarioBucket) => void;
  onProgress?: (completed: number, totalTarget: number, activeVus: number) => void;
  sendRequest?: (
    request: HttpRequestSpec,
    envVariables: EnvVariable[],
    collectionAuth?: AuthConfig | null,
    collectionHeaders?: KeyValueItem[] | null
  ) => Promise<HttpResponseData>;
  tickMs?: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]! * 100) / 100;
}

function applyQuickExtractors(
  req: HttpRequestSpec,
  resp: HttpResponseData,
  vars: EnvVariable[]
): EnvVariable[] {
  const next = new Map<string, EnvVariable>();
  for (const v of vars) if (v.key.trim()) next.set(v.key.trim(), v);
  for (const ext of resp.extractedVars ?? []) {
    if (ext.matched && ext.value !== null && ext.targetVar.trim()) {
      next.set(ext.targetVar.trim(), { key: ext.targetVar.trim(), value: ext.value, secret: ext.secret, enabled: true });
    }
  }
  if ((resp.extractedVars?.length ?? 0) === 0 && (req.extractors?.length ?? 0) > 0) {
    for (const e of req.extractors ?? []) {
      if (!e.enabled || !e.expression.trim() || !e.targetVar.trim()) continue;
      let val: string | null = null;
      if (e.source === "json_path") {
        try {
          const r = evaluateJsonPath(JSON.parse(resp.body), e.expression);
          if (r.ok && r.matches.length > 0) val = typeof r.matches[0] === "string" ? r.matches[0] : JSON.stringify(r.matches[0]);
        } catch { val = null; }
      } else if (e.source === "header") {
        val = resp.headers.find((h) => h.key.toLowerCase() === e.expression.trim().toLowerCase())?.value ?? null;
      } else if (e.source === "regex") {
        try { val = new RegExp(e.expression).exec(resp.body)?.[1] ?? null; } catch { val = null; }
      }
      if (val !== null) next.set(e.targetVar.trim(), { key: e.targetVar.trim(), value: val, secret: e.secret, enabled: true });
    }
  }
  return Array.from(next.values());
}

function expandStageTimeline(stages: ScenarioStage[]): number[] {
  const source = stages.length > 0
    ? stages
    : [{ id: "default", label: "Default", durationSec: 1, targetVus: 1 }];
  const perSecondVus: number[] = [];
  let prevVus = 0;
  for (const stage of source) {
    const secs = Math.max(1, Math.min(3600, Math.round(stage.durationSec || 1)));
    const target = Math.max(1, Math.min(200, Math.round(stage.targetVus || 1)));
    const startVus = prevVus === 0 ? Math.min(1, target) : prevVus;
    for (let i = 1; i <= secs; i++) {
      const ratio = i / secs;
      const vus = Math.max(1, Math.round(startVus + (target - startVus) * ratio));
      perSecondVus.push(vus);
    }
    prevVus = target;
  }
  return perSecondVus;
}

export async function runScenarioBenchmark(
  config: ScenarioRunConfig,
  collection: CollectionFile,
  envVars: EnvVariable[],
  hooks: ScenarioBenchmarkHooks = {}
): Promise<ScenarioRunReport> {
  const chain: HttpRequestSpec[] = config.requestIds.length > 0
    ? config.requestIds
        .map((id) => collection.requests.find((r) => r.id === id))
        .filter((r): r is HttpRequestSpec => Boolean(r))
    : [...collection.requests];

  if (chain.length === 0) {
    return {
      name: config.name || collection.name,
      totalRequests: 0, totalErrors: 0, avgRps: 0,
      p50Ms: 0, p95Ms: 0, p99Ms: 0, durationMs: 0, buckets: [],
    };
  }

  const isCancelled = hooks.isCancelled ?? (() => false);
  const transport = hooks.sendRequest ?? ((r, v, a, h) => sendHttpRequest(r, v, a, h));
  const maxRequests = Math.max(1, Math.floor(config.maxTotalRequests || 100));
  const tickMs = Math.max(5, hooks.tickMs ?? 1000);
  const timeline = expandStageTimeline(config.stages);
  const startedAt = performance.now();

  const allLatencies: number[] = [];
  const buckets: ScenarioBucket[] = [];
  let totalLaunched = 0;
  let totalCompleted = 0;
  let totalErrors = 0;

  for (let secIdx = 0; secIdx < timeline.length; secIdx++) {
    if (isCancelled() || totalLaunched >= maxRequests) break;
    const vus = timeline[secIdx]!;
    const remSecs = timeline.length - secIdx;
    const remBudget = maxRequests - totalLaunched;
    const bucketSoftCap = remSecs > 1 ? Math.max(vus, Math.ceil(remBudget / remSecs)) : remBudget;

    const bucketStart = performance.now();
    const bucketEnd = bucketStart + tickMs;
    const bucketLatencies: number[] = [];
    let bucketLaunched = 0;
    let bucketTotal = 0;
    let bucketErrors = 0;

    const runVu = async () => {
      let vuVars = structuredClone(envVars);
      while (!isCancelled() && totalLaunched < maxRequests && bucketLaunched < bucketSoftCap) {
        const iterStart = performance.now();
        for (const req of chain) {
          if (isCancelled() || totalLaunched >= maxRequests || bucketLaunched >= bucketSoftCap) break;
          totalLaunched++;
          bucketLaunched++;
          const t0 = performance.now();
          try {
            const resp = await transport(req, vuVars, collection.auth ?? null, collection.headers ?? null);
            const dur = resp.durationMs > 0 ? resp.durationMs : Math.max(0.1, performance.now() - t0);
            bucketLatencies.push(dur);
            allLatencies.push(dur);
            bucketTotal++;
            totalCompleted++;
            const failed = resp.status >= 400 || resp.assertions.some((a) => !a.passed);
            if (failed) { bucketErrors++; totalErrors++; }
            vuVars = applyQuickExtractors(req, resp, vuVars);
          } catch {
            const dur = Math.max(0.1, performance.now() - t0);
            bucketLatencies.push(dur);
            allLatencies.push(dur);
            bucketTotal++;
            totalCompleted++;
            bucketErrors++;
            totalErrors++;
          }
          hooks.onProgress?.(totalCompleted, maxRequests, vus);
        }
        const now = performance.now();
        if (now >= bucketEnd) break;
        if (now - iterStart < 2) {
          await new Promise((r) => setTimeout(r, Math.min(4, Math.max(1, bucketEnd - now))));
        }
      }
    };

    const workers = Array.from({ length: Math.min(vus, remBudget) }, () => runVu());
    await Promise.all(workers);

    const bucketElapsedSec = Math.max(0.001, (performance.now() - bucketStart) / 1000);
    const normalizedSec = Math.max(tickMs / 1000, bucketElapsedSec);
    bucketLatencies.sort((a, b) => a - b);
    const bucket: ScenarioBucket = {
      sec: secIdx + 1,
      vus,
      rps: Math.round((bucketTotal / normalizedSec) * 100) / 100,
      p50Ms: percentile(bucketLatencies, 50),
      p95Ms: percentile(bucketLatencies, 95),
      p99Ms: percentile(bucketLatencies, 99),
      errorRate: bucketTotal > 0 ? Math.round((bucketErrors / bucketTotal) * 10000) / 100 : 0,
      total: bucketTotal,
      errors: bucketErrors,
    };
    buckets.push(bucket);
    hooks.onBucket?.(bucket);
  }

  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
  allLatencies.sort((a, b) => a - b);
  return {
    name: config.name || collection.name,
    totalRequests: totalCompleted,
    totalErrors,
    avgRps: Math.round((totalCompleted / (durationMs / 1000)) * 100) / 100,
    p50Ms: percentile(allLatencies, 50),
    p95Ms: percentile(allLatencies, 95),
    p99Ms: percentile(allLatencies, 99),
    durationMs,
    buckets,
  };
}

export function formatScenarioMarkdown(report: ScenarioRunReport): string {
  const errPct = report.totalRequests > 0
    ? ((report.totalErrors / report.totalRequests) * 100).toFixed(2)
    : "0.00";
  const rows = report.buckets
    .map((b) => `| ${b.sec}s | ${b.vus} | ${b.total} | ${b.rps} | ${b.p50Ms} ms | ${b.p95Ms} ms | ${b.p99Ms} ms | ${b.errorRate}% |`)
    .join("\n");
  return [
    `# Scenario Benchmark Report — ${report.name}`,
    ``,
    `- **Total Requests**: ${report.totalRequests} (${report.totalErrors} errors, ${errPct}%)`,
    `- **Average RPS**: ${report.avgRps}`,
    `- **Latency**: P50 ${report.p50Ms} ms · P95 ${report.p95Ms} ms · P99 ${report.p99Ms} ms`,
    `- **Duration**: ${report.durationMs} ms`,
    ``,
    `| Sec | VUs | Reqs | RPS | P50 | P95 | P99 | Error % |`,
    `|-----|-----|------|-----|-----|-----|-----|---------|`,
    rows,
    ``,
  ].join("\n");
}

export function formatScenarioCsv(report: ScenarioRunReport): string {
  const header = "sec,vus,total,errors,rps,p50Ms,p95Ms,p99Ms,errorRate";
  const lines = report.buckets.map((b) =>
    [b.sec, b.vus, b.total, b.errors, b.rps, b.p50Ms, b.p95Ms, b.p99Ms, b.errorRate].join(",")
  );
  return `${header}\n${lines.join("\n")}\n`;
}
