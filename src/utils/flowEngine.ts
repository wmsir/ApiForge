import { dbExecuteQuery } from "../services/protocolBridge";
import { extractErrorMessage, sendHttpRequest } from "../services/tauriBridge";
import type {
  AuthConfig, CollectionFile, DbQueryRequest, DbQueryResponse, EnvVariable,
  HttpRequestSpec, HttpResponseData, KeyValueItem,
} from "../types/api";
import type { FlowNode, FlowRunReport, FlowStepOutcome, SavedTestFlow } from "../types/v028";
import { runPostResponseScriptAsync, runPreRequestScriptAsync } from "./asyncScriptRunner";
import { executeDagNodes, hasCustomDagGraph, type DagFlowState, type NodeExecOutcome } from "./flowDagExec";
import { interpolateTemplate, redactSecrets } from "./interpolation";
import { evaluateJsonPath } from "./jsonPath";

export interface FlowExecutionHooks {
  isCancelled?: () => boolean;
  onStep?: (step: FlowStepOutcome) => void;
  sendRequest?: (
    request: HttpRequestSpec,
    envVariables: EnvVariable[],
    collectionAuth?: AuthConfig | null,
    collectionHeaders?: KeyValueItem[] | null
  ) => Promise<HttpResponseData>;
  dbQuery?: (req: DbQueryRequest) => Promise<DbQueryResponse>;
}

const MAX_LOOP_COUNT = 100;
const MAX_DELAY_MS = 60_000;

function applyVarUpdates(vars: EnvVariable[], updates: { key: string; value: string | null }[]): EnvVariable[] {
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

function mergedVarList(state: DagFlowState): EnvVariable[] {
  const map = new Map<string, EnvVariable>();
  for (const v of state.globalVars) if (v.enabled && v.key.trim()) map.set(v.key.trim(), v);
  for (const v of state.envVars) if (v.enabled && v.key.trim()) map.set(v.key.trim(), v);
  return Array.from(map.values());
}

function evaluateCondition(expr: string, state: DagFlowState): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  const varList = mergedVarList(state);
  const vars: Record<string, string> = Object.fromEntries(varList.map((v) => [v.key.trim(), v.value]));
  const interpolated = interpolateTemplate(trimmed, varList);
  const response = { status: state.lastStatus, body: state.lastBody, durationMs: state.lastDurationMs };
  const fn = new Function(
    "vars", "env", "status", "body", "response",
    "window", "document", "globalThis", "self", "fetch", "XMLHttpRequest",
    "WebSocket", "localStorage", "sessionStorage", "indexedDB", "navigator", "location",
    `"use strict"; return Boolean(${interpolated});`
  );
  return Boolean(fn(vars, vars, state.lastStatus, state.lastBody, response, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined));
}

async function sleepCancellable(ms: number, isCancelled: () => boolean): Promise<number> {
  let remaining = Math.max(0, Math.min(ms, MAX_DELAY_MS));
  const start = performance.now();
  while (remaining > 0 && !isCancelled()) {
    const chunk = Math.min(remaining, 100);
    await new Promise((r) => setTimeout(r, chunk));
    remaining -= chunk;
  }
  return Math.max(0, Math.round(performance.now() - start));
}

function applyResponseExtractors(req: HttpRequestSpec, resp: HttpResponseData, state: DagFlowState): void {
  for (const ext of resp.extractedVars ?? []) {
    if (ext.matched && ext.value !== null && ext.targetVar.trim()) {
      state.envVars = applyVarUpdates(state.envVars, [{ key: ext.targetVar.trim(), value: ext.value }]);
    }
  }
  if ((resp.extractedVars?.length ?? 0) > 0 || (req.extractors?.length ?? 0) === 0) return;
  for (const e of req.extractors ?? []) {
    if (!e.enabled || !e.expression.trim() || !e.targetVar.trim()) continue;
    let val: string | null = null;
    if (e.source === "json_path") {
      try {
        const res = evaluateJsonPath(JSON.parse(resp.body), e.expression);
        if (res.ok && res.matches.length > 0) val = typeof res.matches[0] === "string" ? res.matches[0] : JSON.stringify(res.matches[0]);
      } catch { val = null; }
    } else if (e.source === "header") {
      val = resp.headers.find((h) => h.key.toLowerCase() === e.expression.trim().toLowerCase())?.value ?? null;
    } else if (e.source === "regex") {
      try { val = new RegExp(e.expression).exec(resp.body)?.[1] ?? null; } catch { val = null; }
    }
    if (val !== null) state.envVars = applyVarUpdates(state.envVars, [{ key: e.targetVar.trim(), value: val }]);
  }
}

async function runNode(
  node: FlowNode,
  depth: number,
  collection: CollectionFile,
  state: DagFlowState,
  hooks: FlowExecutionHooks
): Promise<NodeExecOutcome> {
  const isCancelled = hooks.isCancelled ?? (() => false);
  const emit = (step: FlowStepOutcome) => { state.steps.push(step); hooks.onStep?.(step); };
  if (isCancelled()) return { ok: false };
  if (!node.enabled) {
    emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: true, skipped: true, durationMs: 0, detail: "Skipped (disabled)", depth });
    return { ok: true };
  }

  const t0 = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - t0));
  const transport = hooks.sendRequest ?? ((r, v, a, h) => sendHttpRequest(r, v, a, h));
  const dbRunner = hooks.dbQuery ?? dbExecuteQuery;
  const scriptOpts = { sendRequest: (r: HttpRequestSpec, v: EnvVariable[]) => transport(r, v, collection.auth ?? null, collection.headers ?? null), dbQuery: dbRunner };

  if (node.type === "delay") {
    const waited = await sleepCancellable(node.delayMs ?? 0, isCancelled);
    emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: true, durationMs: waited, detail: `Waited ${waited} ms`, depth });
    return { ok: true };
  }

  if (node.type === "request") {
    const rawReq = collection.requests.find((r) => r.id === node.requestId);
    if (!rawReq) {
      emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: false, durationMs: elapsed(), detail: `Request not found: ${node.requestId ?? "(none)"}`, depth });
      return { ok: false };
    }
    try {
      const pre = await runPreRequestScriptAsync(rawReq.preRequestScript ?? "", rawReq, state.envVars, state.globalVars, scriptOpts);
      state.envVars = applyVarUpdates(state.envVars, pre.envUpdates);
      state.globalVars = applyVarUpdates(state.globalVars, pre.globalUpdates);
      const resp = await transport(pre.request, mergedVarList(state), collection.auth ?? null, collection.headers ?? null);
      applyResponseExtractors(pre.request, resp, state);
      let parsedBody: unknown = resp.body;
      try { parsedBody = JSON.parse(resp.body); } catch { /* keep raw */ }
      state.lastStatus = resp.status;
      state.lastBody = parsedBody;
      state.lastDurationMs = resp.durationMs;
      if (node.saveVar?.trim()) state.envVars = applyVarUpdates(state.envVars, [{ key: node.saveVar.trim(), value: resp.body }]);
      const post = await runPostResponseScriptAsync(rawReq.postResponseScript ?? "", pre.request, resp, state.envVars, state.globalVars, scriptOpts);
      state.envVars = applyVarUpdates(state.envVars, post.envUpdates);
      state.globalVars = applyVarUpdates(state.globalVars, post.globalUpdates);
      const checks = [...resp.assertions.map((a) => a.passed), ...post.tests.map((t) => t.passed)];
      const passed = !pre.error && !post.error && (checks.length === 0 ? resp.status < 400 : checks.every(Boolean));
      const detail = redactSecrets(pre.error ?? post.error ?? `${pre.request.method} ${resp.status} ${resp.statusText}`, mergedVarList(state));
      emit({ nodeId: node.id, nodeName: node.name || rawReq.name, nodeType: node.type, passed, durationMs: resp.durationMs, status: resp.status, detail, depth });
      return { ok: passed };
    } catch (err) {
      emit({ nodeId: node.id, nodeName: node.name || rawReq.name, nodeType: node.type, passed: false, durationMs: elapsed(), detail: redactSecrets(extractErrorMessage(err), mergedVarList(state)), depth });
      return { ok: false };
    }
  }

  if (node.type === "db_query") {
    if (!node.dbConfig) {
      emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: false, durationMs: elapsed(), detail: "Missing database configuration", depth });
      return { ok: false };
    }
    try {
      const vars = mergedVarList(state);
      const cfg = node.dbConfig;
      const res = await dbRunner({
        ...cfg,
        host: interpolateTemplate(cfg.host, vars),
        username: cfg.username ? interpolateTemplate(cfg.username, vars) : cfg.username,
        password: cfg.password ? interpolateTemplate(cfg.password, vars) : cfg.password,
        database: cfg.database ? interpolateTemplate(cfg.database, vars) : cfg.database,
        command: interpolateTemplate(cfg.command, vars),
      });
      if (node.saveVar?.trim()) state.envVars = applyVarUpdates(state.envVars, [{ key: node.saveVar.trim(), value: res.rawText }]);
      emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: res.ok, durationMs: res.durationMs, detail: redactSecrets(res.error ?? res.banner, vars), depth });
      return { ok: res.ok };
    } catch (err) {
      emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: false, durationMs: elapsed(), detail: extractErrorMessage(err), depth });
      return { ok: false };
    }
  }

  if (node.type === "script") {
    const dummyReq: HttpRequestSpec = { id: node.id, name: node.name, method: "GET", url: "", params: [], headers: [], auth: { type: "none" }, body: { mode: "none" }, assertions: [], timeoutMs: 15000, followRedirects: true };
    const out = await runPreRequestScriptAsync(node.scriptCode ?? "", dummyReq, state.envVars, state.globalVars, scriptOpts);
    state.envVars = applyVarUpdates(state.envVars, out.envUpdates);
    state.globalVars = applyVarUpdates(state.globalVars, out.globalUpdates);
    const failedTest = out.tests.find((t) => !t.passed);
    const passed = !out.error && !failedTest;
    const detail = out.error ?? (failedTest ? `Failed: ${failedTest.name} (${failedTest.error ?? "assertion"})` : `Executed (${out.tests.length} tests, ${out.logs.length} logs)`);
    emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed, durationMs: elapsed(), detail, depth });
    return { ok: passed };
  }

  if (node.type === "condition") {
    let matched = false;
    try { matched = evaluateCondition(node.expression ?? "", state); }
    catch (err) {
      emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: false, durationMs: elapsed(), detail: `Condition error: ${extractErrorMessage(err)}`, depth });
      return { ok: false, conditionMatched: false };
    }
    emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: true, durationMs: elapsed(), detail: `${node.expression ?? ""} -> ${matched ? "TRUE (Then)" : "FALSE (Else)"}`, depth });
    let allOk = true;
    for (const child of matched ? (node.children ?? []) : (node.elseChildren ?? [])) {
      if (isCancelled()) break;
      if (!(await runNode(child, depth + 1, collection, state, hooks)).ok) allOk = false;
    }
    return { ok: allOk, conditionMatched: matched };
  }

  if (node.type === "loop") {
    const count = Math.max(0, Math.min(Math.floor(node.loopCount ?? 1), MAX_LOOP_COUNT));
    const loopVar = node.loopVar?.trim() || "loopIndex";
    let allOk = true;
    let completed = 0;
    for (let i = 0; i < count && !isCancelled(); i++) {
      state.envVars = applyVarUpdates(state.envVars, [{ key: loopVar, value: String(i) }]);
      for (const child of node.children ?? []) {
        if (isCancelled()) break;
        if (!(await runNode(child, depth + 1, collection, state, hooks)).ok) allOk = false;
      }
      completed++;
    }
    emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: allOk, durationMs: elapsed(), detail: `Completed ${completed}/${count} iterations (${loopVar})`, depth });
    return { ok: allOk };
  }

  const children = node.children ?? [];
  const results = await Promise.all(children.map(async (child) => {
    const branch: DagFlowState = { envVars: structuredClone(state.envVars), globalVars: structuredClone(state.globalVars), lastStatus: state.lastStatus, lastBody: state.lastBody, lastDurationMs: state.lastDurationMs, steps: [] };
    const res = await runNode(child, depth + 1, collection, branch, { ...hooks, onStep: (s) => hooks.onStep?.(s) });
    return { ok: res.ok, branch };
  }));
  let allOk = true;
  for (const r of results) {
    if (!r.ok) allOk = false;
    state.steps.push(...r.branch.steps);
    state.envVars = applyVarUpdates(state.envVars, r.branch.envVars.map((v) => ({ key: v.key, value: v.value })));
  }
  emit({ nodeId: node.id, nodeName: node.name, nodeType: node.type, passed: allOk, durationMs: elapsed(), detail: `Ran ${children.length} branches in parallel`, depth });
  return { ok: allOk };
}

export async function executeTestFlow(
  flow: SavedTestFlow,
  collection: CollectionFile,
  envVars: EnvVariable[],
  globalVars: EnvVariable[],
  hooks: FlowExecutionHooks = {}
): Promise<FlowRunReport> {
  const startedAt = Date.now();
  const t0 = performance.now();
  const state: DagFlowState = { envVars: structuredClone(envVars), globalVars: structuredClone(globalVars), lastStatus: 0, lastBody: null, lastDurationMs: 0, steps: [] };
  const isCancelled = hooks.isCancelled ?? (() => false);

  if (hasCustomDagGraph(flow.nodes)) {
    await executeDagNodes(flow.nodes, state, isCancelled, (node, branchState) =>
      runNode(node, 0, collection, branchState, hooks)
    );
  } else {
    for (const node of flow.nodes) {
      if (isCancelled()) break;
      await runNode(node, 0, collection, state, hooks);
    }
  }

  return {
    flowId: flow.id,
    flowName: flow.name,
    totalSteps: state.steps.length,
    passedSteps: state.steps.filter((s) => s.passed && !s.skipped).length,
    failedSteps: state.steps.filter((s) => !s.passed).length,
    totalDurationMs: Math.max(1, Math.round(performance.now() - t0)),
    steps: state.steps,
    startedAt,
  };
}

export function formatFlowReportMarkdown(report: FlowRunReport): string {
  const rows = report.steps.map((s, i) => {
    const indent = s.depth > 0 ? `${"  ".repeat(s.depth)}↳ ` : "";
    const status = s.status !== undefined ? `\`${s.status}\`` : "—";
    const outcome = s.skipped ? "SKIP" : s.passed ? "PASS" : "FAIL";
    return `| ${i + 1} | ${indent}${s.nodeName} | \`${s.nodeType}\` | ${status} | ${s.durationMs} ms | **${outcome}** | ${s.detail.replace(/\|/g, "\\|")} |`;
  }).join("\n");
  return `# ApiForge Test Flow Report — ${report.flowName}\n\n- **Total Steps**: ${report.totalSteps} (${report.passedSteps} passed, ${report.failedSteps} failed)\n- **Duration**: ${report.totalDurationMs} ms\n\n| # | Step | Type | Status | Latency | Result | Detail |\n|---|------|------|--------|---------|--------|--------|\n${rows}\n`;
}

function escXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function formatFlowReportJunit(report: FlowRunReport): string {
  const cases = report.steps.map((s) => {
    const attrs = `classname="${escXml(report.flowName)}" name="${escXml(s.nodeName)}" time="${(s.durationMs / 1000).toFixed(3)}"`;
    if (s.skipped) return `    <testcase ${attrs}><skipped message="${escXml(s.detail)}" /></testcase>`;
    if (!s.passed) return `    <testcase ${attrs}><failure message="${escXml(s.detail)}" /></testcase>`;
    return `    <testcase ${attrs} />`;
  }).join("\n");
  const totalSec = (report.totalDurationMs / 1000).toFixed(3);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ApiForge" tests="${report.totalSteps}" failures="${report.failedSteps}" time="${totalSec}">\n  <testsuite name="${escXml(report.flowName)}" tests="${report.totalSteps}" failures="${report.failedSteps}" time="${totalSec}">\n${cases}\n  </testsuite>\n</testsuites>\n`;
}
