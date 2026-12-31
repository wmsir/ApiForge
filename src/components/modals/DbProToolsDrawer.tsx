import { Check, Copy, Database, Download, Edit3, Layers, Loader2, Play, Radio, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  executeKafkaTail, executeMongoAggregate, executeSqliteMutation, exportDbResult,
} from "../../services/v070Bridge";
import type { DbQueryRequest, DbQueryResponse } from "../../types/protocols";
import type { DbExportFormat, DbExportResponse, KafkaTailResponse } from "../../types/v070";

export interface DbProToolsDrawerProps {
  dict: I18nDict;
  request: DbQueryRequest;
  columns?: string[];
  rows?: Record<string, unknown>[];
  tableName?: string;
  initialTab?: "export_edit" | "kafka_tail" | "mongo_pipeline";
  onNotify: (msg: string) => void;
  onMutationExecuted?: (res: DbQueryResponse) => void;
  onClose: () => void;
}

type DrawerTab = "export_edit" | "kafka_tail" | "mongo_pipeline";
const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const STAGE_PRESETS: Record<string, Record<string, unknown>> = {
  $match: { $match: { status: "active" } },
  $group: { $group: { _id: "$category", count: { $sum: 1 } } },
  $sort: { $sort: { count: -1 } },
  $limit: { $limit: 20 },
};

function sqlQuoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function sqlQuoteVal(raw: string): string {
  const trimmed = raw.trim();
  if (/^null$/i.test(trimmed)) return "NULL";
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
  return `'${raw.replace(/'/g, "''")}'`;
}

function formatDbResText(res: DbQueryResponse): string {
  if (res.rawText && res.rawText.trim()) return res.rawText;
  if (res.result !== undefined) return JSON.stringify(res.result, null, 2);
  return JSON.stringify(res, null, 2);
}

export function DbProToolsDrawer({
  dict, request, columns = [], rows = [], tableName = "records", initialTab = "export_edit", onNotify, onMutationExecuted, onClose,
}: DbProToolsDrawerProps) {
  const titleId = useId();
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Export & Inline Edit state
  const [exportFmt, setExportFmt] = useState<DbExportFormat>("csv");
  const [tblName, setTblName] = useState(tableName);
  const [exportRes, setExportRes] = useState<DbExportResponse | null>(null);
  const [rowIdx, setRowIdx] = useState(0);
  const inferredCols = useMemo(() => {
    if (columns.length > 0) return columns;
    const first = rows[0];
    return first ? Object.keys(first) : ["id", "name"];
  }, [columns, rows]);
  const [editCol, setEditCol] = useState(inferredCols[1] ?? inferredCols[0] ?? "name");
  const [pkCol, setPkCol] = useState(inferredCols.includes("id") ? "id" : inferredCols[0] ?? "id");
  const [newVal, setNewVal] = useState("");
  const [customSql, setCustomSql] = useState("");
  const [mutRes, setMutRes] = useState<DbQueryResponse | null>(null);

  // Kafka Live Tail state
  const [topic, setTopic] = useState("events");
  const [partition, setPartition] = useState(0);
  const [filterRegex, setFilterRegex] = useState("");
  const [maxMessages, setMaxMessages] = useState(50);
  const [kafkaRes, setKafkaRes] = useState<KafkaTailResponse | null>(null);

  // MongoDB Pipeline state
  const [mongoDb, setMongoDb] = useState(request.database || "app");
  const [mongoCol, setMongoCol] = useState(tableName || "items");
  const [pipelineJson, setPipelineJson] = useState(JSON.stringify([STAGE_PRESETS.$match, STAGE_PRESETS.$limit], null, 2));
  const [mongoRes, setMongoRes] = useState<DbQueryResponse | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const generatedUpdateSql = useMemo(() => {
    const row = rows[rowIdx] ?? {};
    const pkVal = row[pkCol];
    const whereLiteral = pkVal === undefined || pkVal === null ? "1" : sqlQuoteVal(String(pkVal));
    return `UPDATE ${sqlQuoteIdent(tblName || "records")} SET ${sqlQuoteIdent(editCol)} = ${sqlQuoteVal(newVal)} WHERE ${sqlQuoteIdent(pkCol)} = ${whereLiteral};`;
  }, [rows, rowIdx, pkCol, tblName, editCol, newVal]);

  const effectiveSql = customSql.trim() ? customSql : generatedUpdateSql;

  const handleExport = async (download: boolean) => {
    if (busy) return;
    setBusy("export");
    try {
      const res = await exportDbResult({ format: exportFmt, tableName: tblName.trim() || "records", columns: inferredCols, rows });
      setExportRes(res);
      if (res.ok && download && typeof document !== "undefined") {
        const blob = new Blob([res.content], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename || `export.${exportFmt === "sql_insert" ? "sql" : exportFmt}`;
        a.click();
        URL.revokeObjectURL(url);
      }
      onNotify(res.ok ? `Exported ${res.rowCount} row(s) as ${res.format}` : res.error || "Export failed");
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleCopyExport = async () => {
    if (!exportRes?.content) return;
    try { await copyTextToClipboard(exportRes.content); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* ignore */ }
  };

  const handleExecMutation = async () => {
    if (busy || !effectiveSql.trim()) return;
    setBusy("mutate");
    try {
      const res = await executeSqliteMutation({ dbPath: (request.database || request.host || "local.db").trim(), sql: effectiveSql });
      setMutRes(res);
      onMutationExecuted?.(res);
      onNotify(res.ok ? `SQLite mutation executed (${res.durationMs} ms)` : res.error || "Mutation failed");
    } catch (err) { onNotify(extractErrorMessage(err)); } finally { setBusy(null); }
  };

  const handleKafkaTail = async () => {
    if (busy || !topic.trim()) return;
    setBusy("kafka");
    try {
      const res = await executeKafkaTail({
        host: request.host || "127.0.0.1", port: request.port || 9092, topic: topic.trim(),
        partition: Math.max(0, Math.floor(partition) || 0),
        maxMessages: Math.max(1, Math.min(500, Math.floor(maxMessages) || 50)),
        filterRegex: filterRegex.trim() || undefined, useTls: request.useTls,
        username: request.username, password: request.password, timeoutMs: request.timeoutMs ?? 8000,
      });
      setKafkaRes(res);
      onNotify(res.summary || res.error || "Kafka tail complete");
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const appendMongoStage = (stageKey: keyof typeof STAGE_PRESETS) => {
    try {
      const parsed: unknown = JSON.parse(pipelineJson || "[]");
      const arr = Array.isArray(parsed) ? [...parsed, STAGE_PRESETS[stageKey]] : [STAGE_PRESETS[stageKey]];
      setPipelineJson(JSON.stringify(arr, null, 2));
    } catch {
      setPipelineJson(JSON.stringify([STAGE_PRESETS[stageKey]], null, 2));
    }
  };

  const handleMongoAgg = async () => {
    if (busy || !mongoCol.trim()) return;
    setBusy("mongo");
    try {
      const res = await executeMongoAggregate({
        host: request.host || "127.0.0.1", port: request.port || 27017,
        database: mongoDb.trim() || "app", collection: mongoCol.trim(), pipelineJson,
        username: request.username, password: request.password, useTls: request.useTls, timeoutMs: request.timeoutMs ?? 10000,
      });
      setMongoRes(res);
      onNotify(res.ok ? `Aggregation finished (${res.durationMs} ms)` : res.error || "Aggregation failed");
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-lg h-full border-l border-slate-700 bg-slate-900 shadow-2xl flex flex-col text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Database className="w-4 h-4 text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "dbProToolsTitle", "DB & Stream Pro Tools")}</h3>
              <div className="text-[10px] font-mono text-slate-400 truncate">{request.engine} · {request.host}:{request.port}</div>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/60 flex items-center gap-1.5">
          {([
            ["export_edit", Edit3, tr(dict, "dbTabExportEdit", "Export & Edit")],
            ["kafka_tail", Radio, tr(dict, "dbTabKafkaTail", "Kafka Tail")],
            ["mongo_pipeline", Layers, tr(dict, "dbTabMongoPipeline", "Mongo Pipeline")],
          ] as const).map(([id, Icon, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)} className={`px-2.5 py-1 rounded-md border inline-flex items-center gap-1 font-medium cursor-pointer ${tab === id ? "border-indigo-500 bg-indigo-950/70 text-indigo-200" : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"}`}>
              <Icon className="w-3.5 h-3.5" /><span>{label}</span>
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
          {tab === "export_edit" && (
            <>
              <section className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5">
                <div className="font-semibold text-slate-200">{tr(dict, "dbExportRowsTitle", "Export Query Rows")} ({rows.length})</div>
                <div className="grid grid-cols-2 gap-2">
                  <select value={exportFmt} onChange={(e) => setExportFmt(e.target.value as DbExportFormat)} className={`${INP} font-mono`}>
                    <option value="csv" className="bg-slate-900">CSV (RFC 4180)</option>
                    <option value="json" className="bg-slate-900">JSON</option>
                    <option value="sql_insert" className="bg-slate-900">SQL INSERT</option>
                  </select>
                  <input value={tblName} onChange={(e) => setTblName(e.target.value)} placeholder="table_name" className={`${INP} font-mono`} />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button type="button" disabled={busy !== null} onClick={() => void handleExport(false)} className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
                    {busy === "export" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "preview", "Preview")}</span>
                  </button>
                  <button type="button" disabled={busy !== null} onClick={() => void handleExport(true)} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500 inline-flex items-center gap-1 cursor-pointer">
                    <Download className="w-3.5 h-3.5" /><span>{tr(dict, "download", "Download")}</span>
                  </button>
                  {exportRes?.content && (
                    <button type="button" onClick={() => void handleCopyExport()} className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-500 inline-flex items-center gap-1 cursor-pointer">
                      {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}<span>{tr(dict, "copy", "Copy")}</span>
                    </button>
                  )}
                </div>
                {exportRes && <pre className="p-2 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-slate-300 max-h-36 overflow-auto whitespace-pre-wrap break-all">{exportRes.content || exportRes.error}</pre>}
              </section>

              <section className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5">
                <div className="font-semibold text-slate-200">{tr(dict, "dbInlineEditTitle", "Inline Cell Edit → SQLite UPDATE")}</div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1"><span className="text-[10px] text-slate-400">Row #</span><input type="number" min={0} max={Math.max(0, rows.length - 1)} value={rowIdx} onChange={(e) => setRowIdx(Number(e.target.value))} className={`${INP} w-full font-mono`} /></label>
                  <label className="space-y-1"><span className="text-[10px] text-slate-400">Column</span><select value={editCol} onChange={(e) => setEditCol(e.target.value)} className={`${INP} w-full font-mono`}>{inferredCols.map((c) => <option key={c} value={c} className="bg-slate-900">{c}</option>)}</select></label>
                  <label className="space-y-1"><span className="text-[10px] text-slate-400">WHERE Key</span><select value={pkCol} onChange={(e) => setPkCol(e.target.value)} className={`${INP} w-full font-mono`}>{inferredCols.map((c) => <option key={c} value={c} className="bg-slate-900">{c}</option>)}</select></label>
                </div>
                <input value={newVal} onChange={(e) => { setNewVal(e.target.value); setCustomSql(""); }} placeholder={tr(dict, "dbNewCellValPh", "New cell value (or NULL)...")} className={`${INP} w-full font-mono`} />
                <textarea value={effectiveSql} onChange={(e) => setCustomSql(e.target.value)} rows={3} className={`${INP} w-full font-mono resize-y`} />
                <button type="button" disabled={busy !== null} onClick={() => void handleExecMutation()} className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                  {busy === "mutate" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbExecMutation", "Execute UPDATE")}</span>
                </button>
                {mutRes && <pre className={`p-2 rounded border font-mono text-[10px] max-h-32 overflow-auto whitespace-pre-wrap break-all ${mutRes.ok ? "bg-slate-900 border-emerald-500/40 text-emerald-300" : "bg-rose-950/60 border-rose-500/40 text-rose-300"}`}>{mutRes.error || formatDbResText(mutRes)}</pre>}
              </section>
            </>
          )}

          {tab === "kafka_tail" && (
            <section className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1"><span className="text-[10px] text-slate-400">Topic</span><input value={topic} onChange={(e) => setTopic(e.target.value)} className={`${INP} w-full font-mono`} /></label>
                <label className="space-y-1"><span className="text-[10px] text-slate-400">Partition</span><input type="number" min={0} value={partition} onChange={(e) => setPartition(Number(e.target.value))} className={`${INP} w-full font-mono`} /></label>
                <label className="space-y-1"><span className="text-[10px] text-slate-400">Regex Filter</span><input value={filterRegex} onChange={(e) => setFilterRegex(e.target.value)} placeholder="order|payment" className={`${INP} w-full font-mono`} /></label>
                <label className="space-y-1"><span className="text-[10px] text-slate-400">Max Messages</span><input type="number" min={1} max={500} value={maxMessages} onChange={(e) => setMaxMessages(Number(e.target.value))} className={`${INP} w-full font-mono`} /></label>
              </div>
              <button type="button" disabled={busy !== null || !topic.trim()} onClick={() => void handleKafkaTail()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                {busy === "kafka" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}<span>{tr(dict, "dbKafkaTailBtn", "Tail Latest Messages")}</span>
              </button>
              {kafkaRes && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-300 bg-slate-950 p-2 rounded border border-slate-800">
                    <span>{kafkaRes.topic}[{kafkaRes.partition}] · Offset {kafkaRes.latestOffset}</span>
                    <span className="text-indigo-300">Lag {kafkaRes.lag} · Matched {kafkaRes.matchedCount}</span>
                  </div>
                  {kafkaRes.error && <div className="p-2 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[10px]">{kafkaRes.error}</div>}
                  <div className="space-y-1.5 max-h-96 overflow-y-auto">
                    {kafkaRes.records.map((r) => (
                      <div key={`${r.partition}-${r.offset}`} className="p-2 rounded border border-slate-800 bg-slate-950 font-mono text-[11px] space-y-1">
                        <div className="flex items-center justify-between text-[10px] text-slate-400">
                          <span>#{r.offset} {r.key ? `· key=${r.key}` : ""}</span>
                          <span>P{r.partition}</span>
                        </div>
                        <pre className="text-slate-200 whitespace-pre-wrap break-all">{r.value}</pre>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {tab === "mongo_pipeline" && (
            <section className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1"><span className="text-[10px] text-slate-400">Database</span><input value={mongoDb} onChange={(e) => setMongoDb(e.target.value)} className={`${INP} w-full font-mono`} /></label>
                <label className="space-y-1"><span className="text-[10px] text-slate-400">Collection</span><input value={mongoCol} onChange={(e) => setMongoCol(e.target.value)} className={`${INP} w-full font-mono`} /></label>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] text-slate-400">{tr(dict, "dbMongoAddStage", "Add Stage")}:</span>
                {(["$match", "$group", "$sort", "$limit"] as const).map((st) => (
                  <button key={st} type="button" onClick={() => appendMongoStage(st)} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-indigo-300 hover:border-indigo-500 font-mono text-[10px] cursor-pointer">+ {st}</button>
                ))}
              </div>
              <textarea value={pipelineJson} onChange={(e) => setPipelineJson(e.target.value)} rows={8} className={`${INP} w-full font-mono resize-y`} />
              <button type="button" disabled={busy !== null || !mongoCol.trim()} onClick={() => void handleMongoAgg()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                {busy === "mongo" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbMongoRunAgg", "Run Aggregation")}</span>
              </button>
              {mongoRes && <pre className={`p-2.5 rounded border font-mono text-[11px] max-h-64 overflow-auto whitespace-pre-wrap break-all ${mongoRes.ok ? "bg-slate-950 border-slate-800 text-slate-200" : "bg-rose-950/60 border-rose-500/40 text-rose-300"}`}>{mongoRes.error || formatDbResText(mongoRes)}</pre>}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
