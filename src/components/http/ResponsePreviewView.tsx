import { AlertTriangle, Download, ShieldCheck, Sparkles, Table2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { saveTextWithDialog } from "../../services/tauriBridge";
import { isAiSseResponse } from "../../utils/aiSseRenderer";
import { formatBytes, MAX_DISPLAY_CHARS, truncateForDisplay } from "../../utils/format";
import { AiSseStreamViewer } from "./AiSseStreamViewer";
import { ResponseInspectorPro } from "./ResponseInspectorPro";

interface ResponsePreviewViewProps {
  dict: I18nDict;
  locale: Locale;
  body: string;
  contentType: string;
  formattedJson?: string;
  isJson?: boolean;
  onNotify?: (msg: string) => void;
}

function formatXmlSafe(raw: string): string {
  const normalized = raw.replace(/>\s*</g, ">\n<").trim();
  if (!normalized) return "";
  const lines = normalized.split("\n");
  let depth = 0;
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isClosing = /^<\/[^>]+>/.test(trimmed);
    const isSelfClosing = /\/>$/.test(trimmed) || /^<[?!]/.test(trimmed);
    const isOpeningWithCloseOnSameLine = /^<[^/!?][^>]*>.*<\/[^>]+>$/.test(trimmed);
    if (isClosing) depth = Math.max(0, depth - 1);
    out.push(`${"  ".repeat(depth)}${trimmed}`);
    if (!isClosing && !isSelfClosing && !isOpeningWithCloseOnSameLine && /^<[^/!?]/.test(trimmed)) {
      depth = Math.min(depth + 1, 20);
    }
  }
  return out.join("\n");
}

function extractTableData(raw: string): { columns: string[]; rows: Record<string, string>[] } | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    let list: unknown[] | null = null;
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      for (const k of ["data", "items", "results", "list", "rows", "records"]) {
        if (Array.isArray(obj[k])) {
          list = obj[k] as unknown[];
          break;
        }
      }
    }
    if (!list || list.length === 0) return null;
    const objRows = list
      .slice(0, 200)
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item));
    if (objRows.length === 0) return null;
    const colSet = new Set<string>();
    for (const r of objRows) for (const k of Object.keys(r)) colSet.add(k);
    const columns = Array.from(colSet).slice(0, 20);
    const rows = objRows.map((r) => {
      const rec: Record<string, string> = {};
      for (const c of columns) {
        const v = r[c];
        rec[c] = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
      }
      return rec;
    });
    return { columns, rows };
  } catch {
    return null;
  }
}

function toCsv(columns: string[], rows: Record<string, string>[]): string {
  const esc = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [
    columns.map(esc).join(","),
    ...rows.map((r) => columns.map((c) => esc(r[c] ?? "")).join(",")),
  ].join("\n");
}

export function ResponsePreviewView({
  dict,
  locale,
  body,
  contentType,
  formattedJson,
  isJson = false,
  onNotify,
}: ResponsePreviewViewProps) {
  const [proMode, setProMode] = useState<"standard" | "pro" | "ai_sse">(() =>
    isAiSseResponse(contentType, body) ? "ai_sse" : "standard"
  );
  const lowerCt = contentType.toLowerCase();
  const isHtmlOrSvg = lowerCt.includes("html") || lowerCt.includes("svg");
  const isXml = !isHtmlOrSvg && (lowerCt.includes("xml") || body.trimStart().startsWith("<?xml"));
  const capped = useMemo(() => truncateForDisplay(body, MAX_DISPLAY_CHARS), [body]);
  const tableData = useMemo(() => (isJson ? extractTableData(body) : null), [isJson, body]);

  const textPreview = useMemo(() => {
    if (isHtmlOrSvg || tableData) return "";
    if (isJson && formattedJson !== undefined) {
      return truncateForDisplay(formattedJson, MAX_DISPLAY_CHARS).text;
    }
    if (isXml) return truncateForDisplay(formatXmlSafe(capped.text), MAX_DISPLAY_CHARS).text;
    return capped.text;
  }, [isHtmlOrSvg, tableData, isJson, formattedJson, isXml, capped.text]);

  const handleExportCsv = async () => {
    if (!tableData) return;
    const saved = await saveTextWithDialog(`response-table-${Date.now()}.csv`, toCsv(tableData.columns, tableData.rows));
    if (saved) onNotify?.(`${dict.exportSaved}: ${saved}`);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-1.5 border-b border-slate-800/80 bg-emerald-950/30 text-emerald-300 text-[11px] flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0">
          {tableData ? <Table2 className="w-3.5 h-3.5 shrink-0 text-indigo-400" /> : <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-400" />}
          <span>{tableData ? `${dict.previewTableMode} (${tableData.rows.length})` : dict.previewSandboxHint}</span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {tableData && (
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3 h-3" />
              <span>CSV</span>
            </button>
          )}
          {contentType && (
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700/70">
              {contentType.split(";")[0]?.trim() || contentType}
            </span>
          )}
          <button
            type="button"
            onClick={() => setProMode((v) => (v === "pro" ? "standard" : "pro"))}
            className={`px-2 py-0.5 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer ${proMode === "pro" ? "border-indigo-500 bg-indigo-950 text-indigo-200 font-semibold" : "border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60"}`}
          >
            <Sparkles className="w-3 h-3" />
            <span>{proMode === "pro" ? "Standard Preview" : "Pro Inspector"}</span>
          </button>
          <button
            type="button"
            onClick={() => setProMode((v) => (v === "ai_sse" ? "standard" : "ai_sse"))}
            className={`px-2 py-0.5 rounded border text-[11px] inline-flex items-center gap-1 cursor-pointer ${proMode === "ai_sse" ? "border-emerald-500 bg-emerald-950 text-emerald-200 font-semibold" : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/60"}`}
          >
            <span>{(dict as Record<string, string>).aiSsePreviewBtn || "AI SSE Stream"}</span>
          </button>
        </div>
      </div>

      {proMode === "ai_sse" ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-2">
          <AiSseStreamViewer dict={dict} body={body} />
        </div>
      ) : proMode === "pro" ? (
        <div className="flex-1 min-h-0 flex flex-col">
          <ResponseInspectorPro
            dict={dict}
            response={{
              status: 200, statusText: "OK", durationMs: 0, sizeBytes: body.length,
              contentType, finalUrl: "", headers: [], body, assertions: [], extractedVars: [],
            }}
          />
        </div>
      ) : (
      <>

      {capped.truncated && !tableData && (
        <div className="px-3 py-1.5 border-b border-amber-500/30 bg-amber-950/40 text-amber-300 text-[11px] flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{dict.bodyLargeGuardHint} ({formatBytes(capped.totalChars, locale)})</span>
        </div>
      )}

      {isHtmlOrSvg ? (
        <div className="flex-1 min-h-0 p-2 flex flex-col">
          <iframe sandbox="" referrerPolicy="no-referrer" title="Response Preview" srcDoc={capped.text} className="w-full flex-1 bg-white rounded border border-slate-700" />
        </div>
      ) : tableData ? (
        <div className="flex-1 overflow-auto">
          <table className="w-full text-xs font-mono border-collapse">
            <thead className="sticky top-0 bg-slate-900 border-b border-slate-800">
              <tr>
                <th className="px-2.5 py-1.5 text-start text-slate-500 font-normal">#</th>
                {tableData.columns.map((c) => (
                  <th key={c} className="px-2.5 py-1.5 text-start text-indigo-400 font-semibold whitespace-nowrap">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {tableData.rows.map((row, idx) => (
                <tr key={idx} className="hover:bg-slate-900/60">
                  <td className="px-2.5 py-1.5 text-slate-500">{idx + 1}</td>
                  {tableData.columns.map((c) => (
                    <td key={c} className="px-2.5 py-1.5 text-slate-200 max-w-60 truncate" title={row[c]}>{row[c]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <pre className="flex-1 overflow-auto p-3 text-xs font-mono leading-relaxed whitespace-pre-wrap break-all text-slate-200">
          {textPreview || dict.emptyValue}
        </pre>
      )}
      </>
      )}
    </div>
  );
}
