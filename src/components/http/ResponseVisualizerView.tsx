import { Code2, LayoutGrid, RotateCcw, ShieldCheck, Sparkles, Table2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { HttpResponseData } from "../../types/api";
import type { VisualizerSpec } from "../../types/v100";
import { renderVisualizerHtml } from "../../utils/proxyHighlightPresets";

export interface ResponseVisualizerViewProps {
  dict: I18nDict;
  response: HttpResponseData;
  visualizerSpec?: VisualizerSpec | null;
}

type VisualizerMode = "script" | "table" | "cards" | "custom";

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const DARK_CSS =
  "*{box-sizing:border-box}body{margin:0;padding:14px;background:#020617;color:#e2e8f0;font:12px/1.5 system-ui,-apple-system,sans-serif}" +
  ".meta{font-size:11px;color:#94a3b8;margin-bottom:10px}table{width:100%;border-collapse:collapse;font:12px ui-monospace,monospace}" +
  "th,td{padding:7px 10px;border-bottom:1px solid #1e293b;text-align:left;vertical-align:top;max-width:320px;overflow-wrap:anywhere}" +
  "th{position:sticky;top:0;background:#0f172a;color:#818cf8;font-weight:600}tr:hover td{background:#0f172a}" +
  ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}" +
  ".card{background:#0f172a;border:1px solid #1e293b;border-radius:8px;padding:10px}" +
  ".k{font-size:11px;color:#818cf8;font-family:ui-monospace,monospace;margin-bottom:4px;word-break:break-all}" +
  ".v{font-size:12px;color:#e2e8f0;font-family:ui-monospace,monospace;white-space:pre-wrap;word-break:break-word;margin:0}" +
  ".empty{padding:24px;text-align:center;color:#94a3b8;border:1px dashed #334155;border-radius:8px}";

const escHtml = (raw: string): string =>
  raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const wrapDarkDoc = (bodyHtml: string): string =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${DARK_CSS}</style></head><body>${bodyHtml}</body></html>`;

const isPlainRecord = (val: unknown): val is Record<string, unknown> =>
  Boolean(val) && typeof val === "object" && !Array.isArray(val);

function formatCell(val: unknown, pretty = false): string {
  if (val === null) return "null";
  if (val === undefined) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try { return JSON.stringify(val, null, pretty ? 2 : 0); } catch { return String(val); }
}

function extractArrayRows(parsed: unknown): { sourceKey: string | null; items: unknown[] } | null {
  if (Array.isArray(parsed)) return { sourceKey: null, items: parsed };
  if (!isPlainRecord(parsed)) return null;
  for (const key of ["data", "items", "results", "list", "rows", "records"]) {
    if (Array.isArray(parsed[key])) return { sourceKey: key, items: parsed[key] as unknown[] };
  }
  for (const [key, val] of Object.entries(parsed)) {
    if (Array.isArray(val)) return { sourceKey: key, items: val };
  }
  return { sourceKey: null, items: [parsed] };
}

function buildAutoTableHtml(parsed: unknown, isJson: boolean, emptyMsg: string): string {
  const extracted = isJson ? extractArrayRows(parsed) : null;
  if (!extracted || extracted.items.length === 0) return wrapDarkDoc(`<div class="empty">${escHtml(emptyMsg)}</div>`);
  const capped = extracted.items.slice(0, 250);
  const objRows = capped.filter(isPlainRecord);
  const meta = extracted.sourceKey ? `${extracted.sourceKey} (${extracted.items.length})` : `${extracted.items.length} rows`;
  if (objRows.length === 0) {
    const body = capped.map((v, i) => `<tr><td>${i + 1}</td><td>${escHtml(formatCell(v))}</td></tr>`).join("");
    return wrapDarkDoc(`<div class="meta">${escHtml(meta)}</div><table><thead><tr><th>#</th><th>Value</th></tr></thead><tbody>${body}</tbody></table>`);
  }
  const colSet = new Set<string>();
  for (const row of objRows) for (const k of Object.keys(row)) colSet.add(k);
  const cols = Array.from(colSet).slice(0, 24);
  const head = `<tr><th>#</th>${cols.map((c) => `<th>${escHtml(c)}</th>`).join("")}</tr>`;
  const body = objRows.map((r, i) => `<tr><td>${i + 1}</td>${cols.map((c) => `<td>${escHtml(formatCell(r[c]))}</td>`).join("")}</tr>`).join("");
  return wrapDarkDoc(`<div class="meta">${escHtml(meta)}</div><table><thead>${head}</thead><tbody>${body}</tbody></table>`);
}

function buildKvCardsHtml(parsed: unknown, isJson: boolean, response: HttpResponseData, note: string): string {
  if (isJson && (isPlainRecord(parsed) || Array.isArray(parsed))) {
    const pairs: Array<[string, unknown]> = Array.isArray(parsed)
      ? parsed.slice(0, 80).map((item, idx) => [`#${idx + 1}`, item])
      : Object.entries(parsed).slice(0, 120);
    const cards = pairs
      .map(([k, v]) => `<div class="card"><div class="k">${escHtml(k)}</div><pre class="v">${escHtml(formatCell(v, true))}</pre></div>`)
      .join("");
    return wrapDarkDoc(`<div class="grid">${cards || `<div class="empty">${escHtml(note)}</div>`}</div>`);
  }
  const overview: Array<[string, string]> = [
    ["Status", `${response.status} ${response.statusText}`.trim()],
    ["Content-Type", response.contentType || "—"],
    ["Size (bytes)", String(response.sizeBytes)],
    ["URL", response.finalUrl || "—"],
    ["Body Preview", response.body.slice(0, 1200)],
  ];
  const cards = overview.map(([k, v]) => `<div class="card"><div class="k">${escHtml(k)}</div><pre class="v">${escHtml(v)}</pre></div>`).join("");
  return wrapDarkDoc(`<div class="meta">${escHtml(note)}</div><div class="grid">${cards}</div>`);
}

function buildStarterTemplate(parsed: unknown, isJson: boolean, spec?: VisualizerSpec | null): string {
  if (spec?.template) return spec.template;
  if (isJson && Array.isArray(parsed)) {
    const sample = parsed.find(isPlainRecord);
    const keys = sample ? Object.keys(sample).slice(0, 4) : [];
    const hdrs = keys.length ? keys.map((k) => `<th>${k}</th>`).join("") : "<th>Item</th>";
    const cols = keys.length ? keys.map((k) => `<td>{{${k}}}</td>`).join("") : "<td>{{this}}</td>";
    return `<table><thead><tr><th>#</th>${hdrs}</tr></thead><tbody>{{#each items}}<tr><td>{{@index}}</td>${cols}</tr>{{/each}}</tbody></table>`;
  }
  if (isJson && isPlainRecord(parsed)) {
    const rows = Object.keys(parsed).slice(0, 6).map((k) => `<div class="card"><strong>${k}:</strong> {{${k}}}</div>`).join("\n");
    return `<h3>Response Summary</h3>\n${rows || "<pre>{{body}}</pre>"}`;
  }
  return `<h3>Response ({{status}})</h3>\n<pre>{{body}}</pre>`;
}

export function ResponseVisualizerView({ dict, response, visualizerSpec }: ResponseVisualizerViewProps) {
  const hasScript = Boolean(visualizerSpec?.template?.trim());
  const [mode, setMode] = useState<VisualizerMode>(() => (hasScript ? "script" : "table"));
  const [customDraft, setCustomDraft] = useState<string | null>(null);

  const parsedInfo = useMemo(() => {
    try { return { isJson: true, parsed: JSON.parse(response.body) as unknown }; }
    catch { return { isJson: false, parsed: null as unknown }; }
  }, [response.body]);

  useEffect(() => {
    if (hasScript) setMode("script");
    else setMode((prev) => (prev === "script" ? "table" : prev));
  }, [hasScript, visualizerSpec]);

  const starterTemplate = useMemo(
    () => buildStarterTemplate(parsedInfo.parsed, parsedInfo.isJson, visualizerSpec),
    [parsedInfo.parsed, parsedInfo.isJson, visualizerSpec],
  );
  const customTemplate = customDraft ?? starterTemplate;

  const templateData = useMemo<Record<string, unknown>>(() => {
    if (parsedInfo.isJson && isPlainRecord(parsedInfo.parsed)) return parsedInfo.parsed;
    if (parsedInfo.isJson && Array.isArray(parsedInfo.parsed)) return { items: parsedInfo.parsed, count: parsedInfo.parsed.length };
    return { status: response.status, statusText: response.statusText, contentType: response.contentType, body: response.body };
  }, [parsedInfo, response.status, response.statusText, response.contentType, response.body]);

  const htmlDoc = useMemo(() => {
    if (mode === "script" && visualizerSpec?.template) {
      return renderVisualizerHtml(visualizerSpec.template, visualizerSpec.data ?? {});
    }
    if (mode === "table") {
      return buildAutoTableHtml(parsedInfo.parsed, parsedInfo.isJson, tr(dict, "visualizerNoTableData", "No tabular JSON data found in this response body."));
    }
    if (mode === "cards") {
      return buildKvCardsHtml(parsedInfo.parsed, parsedInfo.isJson, response, tr(dict, "visualizerNoJsonData", "Response body is not JSON; showing response overview."));
    }
    return renderVisualizerHtml(customTemplate, templateData);
  }, [mode, visualizerSpec, parsedInfo, dict, response, customTemplate, templateData]);

  const modes: Array<{ id: VisualizerMode; label: string; icon: typeof Table2; visible: boolean }> = [
    { id: "script", label: tr(dict, "visualizerScriptMode", "Script Visualizer"), icon: Sparkles, visible: hasScript },
    { id: "table", label: tr(dict, "visualizerTableMode", "Auto JSON Table"), icon: Table2, visible: true },
    { id: "cards", label: tr(dict, "visualizerCardsMode", "Key-Value Cards"), icon: LayoutGrid, visible: true },
    { id: "custom", label: tr(dict, "visualizerCustomMode", "Custom Template"), icon: Code2, visible: true },
  ];

  return (
    <div className="flex-1 flex flex-col min-h-0 p-2 gap-2 bg-slate-950/40">
      <div className="flex items-center justify-between gap-2 flex-wrap px-1">
        <div className="flex items-center gap-1 flex-wrap" role="tablist" aria-label={tr(dict, "visualizerModesLabel", "Visualizer modes")}>
          {modes.filter((m) => m.visible).map((m) => {
            const Icon = m.icon;
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMode(m.id)}
                className={`px-2.5 py-1 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  active ? "bg-indigo-950 text-indigo-400 border-indigo-500/50" : "bg-slate-900 text-slate-400 border-slate-800 hover:text-slate-100"
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-emerald-500/30 bg-emerald-950/40 text-emerald-300 text-[10px]">
          <ShieldCheck className="w-3 h-3" aria-hidden="true" />
          <span>{tr(dict, "visualizerSandboxBadge", "Sandboxed")}</span>
        </span>
      </div>

      {mode === "custom" && (
        <div className="rounded-lg border border-slate-800 bg-slate-900/80 p-2 space-y-1.5 shrink-0">
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>{tr(dict, "visualizerTemplateHint", "Supports {{path}}, {{#each items}}...{{/each}}, {{this}}, {{@index}}")}</span>
            {customDraft !== null && (
              <button
                type="button"
                onClick={() => setCustomDraft(null)}
                className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-400 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>{tr(dict, "visualizerResetTemplate", "Reset")}</span>
              </button>
            )}
          </div>
          <textarea
            value={customTemplate}
            onChange={(e) => setCustomDraft(e.target.value)}
            rows={4}
            spellCheck={false}
            placeholder={tr(dict, "visualizerTemplatePlaceholder", "Enter HTML template...")}
            className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y"
          />
        </div>
      )}

      <iframe
        sandbox=""
        referrerPolicy="no-referrer"
        title="Visualizer"
        srcDoc={htmlDoc}
        className="w-full flex-1 bg-slate-950 rounded-lg border border-slate-800"
      />
    </div>
  );
}
