import { invoke } from "@tauri-apps/api/core";
import type { CollectionFile, DbQueryRequest } from "../types/api";
import type { CaptureImportResult } from "../types/v050";
import type {
  DbIntrospectResult, DeviceQaRequest, DeviceQaResponse, EncryptedEnvSyncResult,
  ExternalProgramRequest, ExternalProgramResponse, OpenWireActionRequest, OpenWireActionResponse,
  ProcessIconInfo, RemotePluginCatalogResult, TeamAuditEntry, TeamHubAccessConfig,
  TeamLoginResult, TeamProposal, TeamUserInfo, ThriftCallRequest, ThriftCallResponse,
  WsdlParseResult,
} from "../types/v060";
import * as ohos from "./ohosBridge";

let previewSeq = 0;
const previewUsers = new Map<string, TeamUserInfo & { password: string }>();
const previewAudit: TeamAuditEntry[] = [];
const previewProposals: TeamProposal[] = [];
let previewAccessConfig: TeamHubAccessConfig = { password: "", allowedIps: [] };
let previewEncryptedEnv: { envJson: string; ciphertextB64: string } | null = null;

function invokeOrPreview<T>(cmd: string, args: Record<string, unknown> | undefined, fallback: () => T | Promise<T>): Promise<T> {
  if (ohos.isTauriRuntime()) return invoke<T>(cmd, args);
  if (ohos.isOhosRuntime()) return ohos.ohosInvoke<T>(cmd, args);
  return Promise.resolve(fallback());
}

function makeBadgeSvg(label: string, accent: string): string {
  const ch = (label.trim()[0] || "A").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" rx="6" fill="${accent}"/><text x="12" y="16" font-size="12" font-family="sans-serif" font-weight="700" fill="#fff" text-anchor="middle">${ch}</text></svg>`;
  const encoded = typeof btoa === "function" ? btoa(svg) : "";
  return `data:image/svg+xml;base64,${encoded}`;
}

export function wsdlParseCollection(wsdlXml: string): Promise<WsdlParseResult> {
  return invokeOrPreview("wsdl_parse_collection", { wsdlXml }, () => {
    const nsMatch = wsdlXml.match(/targetNamespace="([^"]+)"/i);
    const svcMatch = wsdlXml.match(/<(?:\w+:)?service\s+name="([^"]+)"/i);
    const epMatch = wsdlXml.match(/location="([^"]+)"/i);
    const opMatches = Array.from(wsdlXml.matchAll(/<(?:\w+:)?operation\s+name="([^"]+)"/gi)).map((m) => m[1] || "Operation");
    const uniqueOps = Array.from(new Set(opMatches.length ? opMatches : ["Execute"]));
    const serviceName = svcMatch?.[1] || "SoapService";
    const targetNamespace = nsMatch?.[1] || "http://example.org/soap";
    const endpoint = epMatch?.[1] || "https://example.org/soap";
    const operations = uniqueOps.map((name) => ({
      name, soapAction: `${targetNamespace.replace(/\/$/, "")}/${name}`, endpoint, targetNamespace,
      inputFields: ["payload"],
      soapEnvelope: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${name} xmlns="${targetNamespace}"/></soap:Body></soap:Envelope>`,
    }));
    const collection: CollectionFile = {
      id: `wsdl-${++previewSeq}`, name: serviceName, fileName: `${serviceName}.json`,
      description: `Imported SOAP service (${targetNamespace})`,
      requests: operations.map((op, i) => ({
        id: `soap-${previewSeq}-${i}`, name: op.name, method: "POST", url: op.endpoint, params: [],
        headers: [
          { key: "Content-Type", value: "text/xml; charset=utf-8", enabled: true },
          { key: "SOAPAction", value: op.soapAction, enabled: true },
        ],
        auth: { type: "none" }, body: { mode: "raw", content: op.soapEnvelope, content_type: "text/xml" },
        assertions: [], timeoutMs: 15000, followRedirects: true, verifyTls: true,
      })),
    };
    return { ok: true, serviceName, targetNamespace, endpoint, operations, collection, warnings: [] };
  });
}

export function thriftInvoke(request: ThriftCallRequest): Promise<ThriftCallResponse> {
  return invokeOrPreview("thrift_invoke", { request }, () => ({
    ok: true, durationMs: 11, methodName: request.methodName || "ping", replyType: "REPLY",
    payload: { preview: true, method: request.methodName, host: request.host, port: request.port ?? 9090 },
    rawHex: "800100020000000470696e67", summary: `Thrift ${request.methodName} @ ${request.host}:${request.port ?? 9090} (preview)`, error: null,
  }));
}

export function openwireExecute(request: OpenWireActionRequest): Promise<OpenWireActionResponse> {
  return invokeOrPreview("openwire_execute", { request }, () => ({
    ok: true, action: request.action || "probe", durationMs: 9, brokerVersion: "ActiveMQ-Preview",
    wireFormatVersion: 12,
    summary: `OpenWire ${request.action} @ ${request.host}:${request.port ?? 61616} (preview)`, error: null,
  }));
}

export function deviceQaAction(request: DeviceQaRequest): Promise<DeviceQaResponse> {
  return invokeOrPreview("device_qa_action", { request }, () => ({
    ok: true, action: request.action,
    devices: request.action === "devices" ? [{ serial: "emulator-5554", state: "device", model: "Pixel_Preview", product: "sdk_phone" }] : [],
    processes: request.action === "frida_ps" ? ["1024 com.example.app", "2048 system_server"] : [],
    summary: `Device QA ${request.action} completed (preview)`, output: `ok: ${request.action}`, error: null,
  }));
}

export function proxyProcessIcons(processes: string[]): Promise<ProcessIconInfo[]> {
  return invokeOrPreview("proxy_process_icons", { processes }, () =>
    processes.map((raw) => {
      const name = raw.trim() || "unknown";
      const low = name.toLowerCase();
      const category = low.includes("chrome") || low.includes("edge") || low.includes("firefox") ? "browser"
        : low.includes("node") || low.includes("python") || low.includes("curl") ? "cli" : "app";
      const accent = category === "browser" ? "#6366f1" : category === "cli" ? "#10b981" : "#64748b";
      return { processName: name, displayName: name, category, accentColor: accent, executablePath: null, badgeSvgDataUri: makeBadgeSvg(name, accent) };
    })
  );
}

export function dbIntrospectSchema(request: DbQueryRequest): Promise<DbIntrospectResult> {
  return invokeOrPreview("db_introspect_schema", { request }, () => ({
    ok: true, engine: String(request.engine || "sqlite"), database: request.database || "main", durationMs: 7,
    tables: [{
      schema: request.database || "public", name: "users", tableType: "TABLE",
      columns: [
        { name: "id", dataType: "INTEGER", nullable: false, isPrimaryKey: true },
        { name: "email", dataType: "VARCHAR(255)", nullable: false, isPrimaryKey: false },
      ],
    }],
    summary: `Introspected 1 table on ${request.engine} (preview)`, error: null,
  }));
}

export function kafkaSchemaRegistryFetch(baseUrl: string, subject: string, version = "latest"): Promise<Record<string, unknown>> {
  return invokeOrPreview("kafka_schema_registry_fetch", { baseUrl: baseUrl.trim(), subject: subject.trim(), version: version.trim() || "latest" }, () => ({
    subject, version: version === "latest" ? 1 : Number(version) || 1, id: 1,
    schema: JSON.stringify({ type: "record", name: subject, fields: [{ name: "id", type: "string" }] }),
  }));
}

export function teamHubListAudit(hubUrl: string, token: string): Promise<TeamAuditEntry[]> {
  return invokeOrPreview("team_hub_list_audit", { hubUrl: hubUrl.trim(), token: token.trim() }, () => structuredClone(previewAudit));
}

export function teamHubListProposals(hubUrl: string, token: string): Promise<TeamProposal[]> {
  return invokeOrPreview("team_hub_list_proposals", { hubUrl: hubUrl.trim(), token: token.trim() }, () => structuredClone(previewProposals));
}

export function teamHubSubmitProposal(hubUrl: string, token: string, title: string, collectionJson: string, summary = ""): Promise<TeamProposal> {
  return invokeOrPreview("team_hub_submit_proposal", { hubUrl: hubUrl.trim(), token: token.trim(), title, collectionJson, summary }, () => {
    let collectionId = `col-${++previewSeq}`, collectionName = "Collection";
    try {
      const parsed = JSON.parse(collectionJson) as Record<string, unknown>;
      if (typeof parsed.id === "string") collectionId = parsed.id;
      if (typeof parsed.name === "string") collectionName = parsed.name;
    } catch { /* keep fallback */ }
    const proposal: TeamProposal = {
      id: `pr-${++previewSeq}`, title: title.trim() || "Update collection", collectionId, collectionName,
      author: "preview-user", status: "open", createdAtMs: Date.now(), collectionJson, summary,
    };
    previewProposals.unshift(proposal);
    previewAudit.unshift({ id: `aud-${++previewSeq}`, timestampMs: Date.now(), actor: "preview-user", role: "editor", action: "proposal.submit", target: collectionName, detail: proposal.title });
    return structuredClone(proposal);
  });
}

export function teamHubApproveProposal(hubUrl: string, token: string, proposalId: string): Promise<TeamProposal> {
  return invokeOrPreview("team_hub_approve_proposal", { hubUrl: hubUrl.trim(), token: token.trim(), proposalId }, () => {
    const found = previewProposals.find((p) => p.id === proposalId);
    if (found) {
      found.status = "approved";
      previewAudit.unshift({ id: `aud-${++previewSeq}`, timestampMs: Date.now(), actor: "admin", role: "admin", action: "proposal.approve", target: found.collectionName, detail: found.id });
      return structuredClone(found);
    }
    return { id: proposalId, title: "Approved", collectionId: "col", collectionName: "Collection", author: "admin", status: "approved", createdAtMs: Date.now(), collectionJson: "{}", summary: "" };
  });
}

export function teamHubSetAccessPolicy(config: TeamHubAccessConfig): Promise<boolean> {
  return invokeOrPreview("team_hub_set_access_policy", { config }, () => {
    previewAccessConfig = { password: config.password, allowedIps: [...config.allowedIps] };
    return Boolean(previewAccessConfig);
  });
}

export function teamHubRegisterUser(username: string, password: string, role: string): Promise<TeamUserInfo> {
  return invokeOrPreview("team_hub_register_user", { username: username.trim(), password, role }, () => {
    const info: TeamUserInfo = { id: `usr-${++previewSeq}`, username: username.trim(), role: role || "editor", createdAtMs: Date.now() };
    previewUsers.set(info.username, { ...info, password });
    return structuredClone(info);
  });
}

export function teamHubLoginUser(hubUrl: string, username: string, password: string): Promise<TeamLoginResult> {
  return invokeOrPreview("team_hub_login_user", { hubUrl: hubUrl.trim(), username: username.trim(), password }, () => {
    const u = previewUsers.get(username.trim());
    if (u && u.password !== password) {
      return { ok: false, username: username.trim(), role: "", token: "", summary: "Invalid credentials", error: "Invalid credentials" };
    }
    const role = u?.role || "admin";
    return { ok: true, username: username.trim(), role, token: `preview-tok-${++previewSeq}`, summary: `Signed in as ${username.trim()} (${role})`, error: null };
  });
}

export function teamHubSyncEncryptedEnv(
  hubUrl: string, token: string, passphrase: string, mode: "push" | "pull", envJson?: string
): Promise<EncryptedEnvSyncResult> {
  return invokeOrPreview(
    "team_hub_sync_encrypted_env",
    { hubUrl: hubUrl.trim(), token: token.trim(), passphrase, mode, ...(envJson !== undefined ? { envJson } : {}) },
    () => {
      if (mode === "push") {
        const raw = envJson ?? "{}";
        const b64 = typeof btoa === "function" ? btoa(unescape(encodeURIComponent(raw))) : "";
        previewEncryptedEnv = { envJson: raw, ciphertextB64: b64 };
        return { ok: true, mode, envJson: null, ciphertextB64: b64, summary: "Encrypted environment pushed (preview)", error: null };
      }
      return {
        ok: true, mode, envJson: previewEncryptedEnv?.envJson ?? "{}",
        ciphertextB64: previewEncryptedEnv?.ciphertextB64 ?? "", summary: "Encrypted environment pulled (preview)", error: null,
      };
    }
  );
}

export function extProgramRun(request: ExternalProgramRequest): Promise<ExternalProgramResponse> {
  return invokeOrPreview("ext_program_run", { request }, () => {
    let parsedJson: unknown = { preview: true, runtime: request.runtime, scriptPath: request.scriptPath };
    if (request.stdinJson?.trim()) {
      try { parsedJson = { echo: JSON.parse(request.stdinJson) as unknown, runtime: request.runtime }; } catch { /* keep default */ }
    }
    return { ok: true, exitCode: 0, stdout: JSON.stringify(parsedJson), stderr: "", parsedJson, durationMs: 5, error: null };
  });
}

export function pluginFetchCatalog(catalogUrl: string): Promise<RemotePluginCatalogResult> {
  return invokeOrPreview("plugin_fetch_catalog", { catalogUrl: catalogUrl.trim() }, () => {
    const plugins = [{
      slug: "sample-response-formatter", name: "Response Formatter", version: "1.0.0",
      category: "response", author: "ApiForge", phase: "post_response", slot: "response_tab",
      description: "Formats structured response payloads into readable cards.",
      code: "export default function run(ctx) { return { title: 'Formatted', body: ctx.body }; }",
      sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", verified: true,
    }];
    return { ok: true, catalogUrl: catalogUrl.trim(), plugins, verifiedCount: 1, summary: "Loaded 1 verified plugin (preview)", error: null };
  });
}

export function captureImportBinary(format: string, filename: string, contentBase64: string): Promise<CaptureImportResult> {
  return invokeOrPreview("capture_import_binary", { format: format.trim() || "auto", filename, contentBase64 }, () => ({
    ok: true, detectedFormat: format === "auto" ? (filename.endsWith(".chls") ? "charles" : "fiddler") : format,
    importedCount: 0, entries: [], warnings: [`Preview mode cannot decode binary archive "${filename}".`],
  }));
}
