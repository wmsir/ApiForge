import { invoke } from "@tauri-apps/api/core";
import type { CollectionFile, DbQueryResponse } from "../types/api";
import type {
  AiContextActionRequest, AiContextActionResponse, DbExportRequest, DbExportResponse,
  GitTextImportResult, GitTextSyncReport, InteractiveDocsConfig, InteractiveDocsStatus,
  KafkaTailRequest, KafkaTailResponse, LanInterfaceInfo, MockFromSchemaRequest,
  MockFromSchemaResponse, MongoAggregateRequest, ProxyComposeRequest, ProxyRepeatAdvancedRequest,
  ProxyRepeatSummary, ProxyReplayResult, QuicHandshakeReport, SimulatorCertRequest,
  SimulatorCertResult, SpecSyncRequest, SpecSyncResult, SqliteMutationRequest, TunDriverCapabilities,
} from "../types/v070";
import * as ohos from "./ohosBridge";

let previewDocsState: InteractiveDocsStatus = {
  running: false, port: 4780, url: "http://127.0.0.1:4780", lanUrl: null,
  title: "API Documentation", endpointCount: 0, allowTryIt: true,
};

function invokeOrBridge<T>(
  cmd: string, args: Record<string, unknown> | undefined, fallback: () => T | Promise<T>
): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

function escapeCsvCell(val: unknown): string {
  const raw = val === null || val === undefined ? "" : typeof val === "object" ? JSON.stringify(val) : String(val);
  return /[",\r\n]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
}

function escapeSqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  if (typeof val === "boolean") return val ? "1" : "0";
  const str = typeof val === "object" ? JSON.stringify(val) : String(val);
  return `'${str.replace(/'/g, "''")}'`;
}

export function probeQuicHandshake(host: string, port = 443, timeoutMs = 4000): Promise<QuicHandshakeReport> {
  return invokeOrBridge("probe_quic_handshake", { host: host.trim(), port, timeoutMs }, () => ({
    quicReachable: true, supportedVersions: ["v1 (0x00000001)"], rttMs: 18, retryReceived: false,
    altSvcH3: `h3=":${port}"; ma=86400`, wireBytesSent: 1200, wireBytesReceived: 128, error: null,
  }));
}

export function detectTunCapabilities(): Promise<TunDriverCapabilities> {
  return invokeOrBridge("detect_tun_capabilities", undefined, () => ({
    platform: "preview", supported: true, elevated: false, driverName: "virtual-tun",
    driverPresent: true, helperTools: ["netsh", "route"],
    summary: "Virtual TUN inspection available in preview mode.",
    guidance: "Run with administrator privileges to enable full system packet capture.",
  }));
}

export function listLocalLanIps(): Promise<LanInterfaceInfo[]> {
  return invokeOrBridge("list_local_lan_ips", undefined, () => [
    { name: "en0", ip: "192.168.1.24", isPrimary: true },
    { name: "eth0", ip: "10.0.0.15", isPrimary: false },
  ]);
}

export function provisionSimulatorCert(request: SimulatorCertRequest): Promise<SimulatorCertResult> {
  return invokeOrBridge("provision_simulator_cert", { request }, () => {
    const cmd = request.target === "ios_simulator"
      ? `xcrun simctl keychain booted add-root-cert "${request.caCertPath}"`
      : `adb ${request.serial ? `-s ${request.serial} ` : ""}push "${request.caCertPath}" /sdcard/Download/apiforge-ca.crt`;
    return {
      ok: true, target: request.target, executedCommand: cmd, dryRun: Boolean(request.dryRun ?? true),
      output: `[preview] ${cmd}`, summary: `Prepared simulator certificate provisioning for ${request.target}.`, error: null,
    };
  });
}

export function executeProxyCompose(request: ProxyComposeRequest): Promise<ProxyReplayResult> {
  return invokeOrBridge("execute_proxy_compose", { request }, () => {
    const body = JSON.stringify({ replayed: true, method: request.method, url: request.url }, null, 2);
    return {
      ok: true, status: 200, durationMs: 24, sizeBytes: body.length,
      headers: [{ key: "Content-Type", value: "application/json", enabled: true }], body,
      waterfall: { dnsMs: 3, connectMs: 5, tlsMs: 6, ttfbMs: 7, downloadMs: 3, totalMs: 24 }, error: null,
    };
  });
}

export function executeProxyRepeatAdvanced(request: ProxyRepeatAdvancedRequest): Promise<ProxyRepeatSummary> {
  return invokeOrBridge("execute_proxy_repeat_advanced", { request }, () => {
    const count = Math.max(1, Math.min(200, request.count || 1));
    const samples = Array.from({ length: count }, (_, i) => 15 + ((i * 7) % 35));
    const sorted = [...samples].sort((a, b) => a - b);
    const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
    return {
      ok: true, total: count, succeeded: count, errorCount: 0,
      p50Ms: pick(0.5), p95Ms: pick(0.95), p99Ms: pick(0.99),
      minMs: sorted[0] ?? 0, maxMs: sorted[sorted.length - 1] ?? 0,
      statusCounts: { "200": count }, samples, error: null,
    };
  });
}

export function syncRemoteSpec(request: SpecSyncRequest): Promise<SpecSyncResult> {
  return invokeOrBridge("sync_remote_spec", { request }, () => {
    let existing: CollectionFile | null = null;
    if (request.existingCollectionJson) {
      try { existing = JSON.parse(request.existingCollectionJson) as CollectionFile; } catch { existing = null; }
    }
    const base = request.url.replace(/\/$/, "");
    return {
      ok: true, added: 2, updated: request.strategy === "add_only" ? 0 : 1,
      preserved: existing?.requests.length ?? 0, removed: 0, mergedCollection: existing,
      diffLines: [`+ GET ${base}/health`, `+ POST ${base}/items`],
      summary: `Synced remote spec using ${request.strategy} strategy (preview).`, error: null,
    };
  });
}

export function executeSqliteMutation(request: SqliteMutationRequest): Promise<DbQueryResponse> {
  return invokeOrBridge("execute_sqlite_mutation", { request }, () => {
    const result = [{ affected_rows: 1, sql: request.sql }];
    return {
      ok: true, engine: "sqlite", durationMs: 4, banner: `SQLite (${request.dbPath})`,
      result, rawText: JSON.stringify(result, null, 2), error: null,
    };
  });
}

export function exportDbResult(request: DbExportRequest): Promise<DbExportResponse> {
  return invokeOrBridge("export_db_result", { request }, () => {
    const { columns: cols, rows } = request;
    const table = request.tableName.trim() || "records";
    let content = "";
    let ext = "json";
    if (request.format === "csv") {
      ext = "csv";
      const header = cols.map(escapeCsvCell).join(",");
      const body = rows.map((row) => {
        const rec = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
        return cols.map((c) => escapeCsvCell(rec[c])).join(",");
      });
      content = [header, ...body].join("\n");
    } else if (request.format === "sql_insert") {
      ext = "sql";
      const colList = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(", ");
      content = rows.map((row) => {
        const rec = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
        const vals = cols.map((c) => escapeSqlLiteral(rec[c])).join(", ");
        return `INSERT INTO "${table.replace(/"/g, '""')}" (${colList}) VALUES (${vals});`;
      }).join("\n");
    } else {
      content = JSON.stringify(rows, null, 2);
    }
    return { ok: true, format: request.format, content, rowCount: rows.length, filename: `${table}.${ext}`, error: null };
  });
}

export function executeKafkaTail(request: KafkaTailRequest): Promise<KafkaTailResponse> {
  return invokeOrBridge("execute_kafka_tail", { request }, () => {
    const partition = request.partition ?? 0;
    const baseRecords = [
      { partition, offset: 101, timestampMs: Date.now() - 2000, key: "evt-1", value: '{"event":"order.created","ok":true}' },
      { partition, offset: 102, timestampMs: Date.now() - 500, key: "evt-2", value: '{"event":"payment.settled","ok":true}' },
    ];
    let filtered = baseRecords;
    if (request.filterRegex?.trim()) {
      try {
        const re = new RegExp(request.filterRegex, "i");
        filtered = baseRecords.filter((r) => re.test(r.key ?? "") || re.test(r.value));
      } catch { filtered = baseRecords; }
    }
    const records = filtered.slice(0, Math.max(1, request.maxMessages ?? 50));
    return {
      ok: true, topic: request.topic, partition, latestOffset: 102, lag: 0, records,
      matchedCount: records.length, summary: `Tailed ${records.length} record(s) from ${request.topic}[${partition}] (preview).`, error: null,
    };
  });
}

export function executeMongoAggregate(request: MongoAggregateRequest): Promise<DbQueryResponse> {
  return invokeOrBridge("execute_mongo_aggregate", { request }, () => {
    let stages = 0;
    try {
      const parsed: unknown = JSON.parse(request.pipelineJson);
      stages = Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return {
        ok: false, engine: "mongodb", durationMs: 1, banner: `${request.database}.${request.collection}`,
        result: null, rawText: "", error: "Pipeline must be a valid JSON array.",
      };
    }
    const result = [{ _id: "active", count: 42 }];
    return {
      ok: true, engine: "mongodb", durationMs: 9,
      banner: `MongoDB ${request.database}.${request.collection} (${stages} stages)`,
      result, rawText: JSON.stringify(result, null, 2), error: null,
    };
  });
}

export function startInteractiveDocs(config: InteractiveDocsConfig): Promise<InteractiveDocsStatus> {
  return invokeOrBridge("start_interactive_docs", { config }, () => {
    let endpointCount = 0;
    try {
      const parsed = JSON.parse(config.collectionJson) as { requests?: unknown[] };
      endpointCount = Array.isArray(parsed.requests) ? parsed.requests.length : 0;
    } catch { endpointCount = 0; }
    const port = config.port || 4780;
    previewDocsState = {
      running: true, port, url: `http://127.0.0.1:${port}`,
      lanUrl: config.bindLan ? `http://192.168.1.24:${port}` : null,
      title: config.title || "API Documentation", endpointCount, allowTryIt: config.allowTryIt,
    };
    return { ...previewDocsState };
  });
}

export function stopInteractiveDocs(): Promise<InteractiveDocsStatus> {
  return invokeOrBridge("stop_interactive_docs", undefined, () => {
    previewDocsState = { ...previewDocsState, running: false };
    return { ...previewDocsState };
  });
}

export function getInteractiveDocsStatus(): Promise<InteractiveDocsStatus> {
  return invokeOrBridge("get_interactive_docs_status", undefined, () => ({ ...previewDocsState }));
}

export function exportGitTextWorkspace(
  workspaceDir: string, collectionJson: string, envsJson = "[]"
): Promise<GitTextSyncReport> {
  return invokeOrBridge("export_git_text_workspace", { workspaceDir, collectionJson, envsJson }, () => ({
    ok: true, workspaceDir,
    writtenFiles: ["collection.yaml", "requests/default/sample.apiforge.yaml", "environments/default.yaml"],
    requestCount: 1, envCount: 1, summary: `Exported plain-text workspace to ${workspaceDir} (preview).`, error: null,
  }));
}

export function importGitTextWorkspace(workspaceDir: string): Promise<GitTextImportResult> {
  return invokeOrBridge("import_git_text_workspace", { workspaceDir }, () => ({
    ok: true, workspaceDir, collection: null, environmentsJson: "[]", conflictFiles: [],
    summary: `Imported plain-text workspace from ${workspaceDir} (preview).`, error: null,
  }));
}

export function runAiContextAction(request: AiContextActionRequest): Promise<AiContextActionResponse> {
  return invokeOrBridge("run_ai_context_action", { request }, () => ({
    ok: true, action: request.action, title: `AI Action: ${request.action}`,
    summary: "Generated offline heuristic analysis (preview).",
    diagnosis: "Checked status code, headers, and payload structure.",
    patchJson: JSON.stringify({ headers: [{ key: "Accept", value: "application/json", enabled: true }] }, null, 2),
    generatedJson: JSON.stringify([{ name: "Boundary Empty Body", category: "edge", body: "{}" }], null, 2),
    items: [{ name: "Boundary Empty Body", category: "edge" }],
    provider: request.provider || "offline", error: null,
  }));
}

export function generateMocksFromSchema(request: MockFromSchemaRequest): Promise<MockFromSchemaResponse> {
  return invokeOrBridge("generate_mocks_from_schema", { request }, () => {
    const samplePayload = { id: "00000000-0000-4000-8000-000000000001", ok: true };
    const rules = [{
      path: request.basePath || "/api/mock",
      status: request.faultProfile?.errorRatePct ? request.faultProfile.errorStatus : 200,
      body: samplePayload, faultProfile: request.faultProfile ?? null,
    }];
    return {
      ok: true, rulesJson: JSON.stringify(rules, null, 2), samplePayload, ruleCount: rules.length,
      summary: `Generated ${rules.length} mock rule(s) for ${request.basePath || "/api/mock"} (preview).`, error: null,
    };
  });
}
