import { BookmarkPlus, ChevronDown, ChevronRight, Database, KeyRound, Loader2, Play, RefreshCw, Search, Table2, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { saveWorkspaceAsset } from "../../services/v028Bridge";
import { dbIntrospectSchema } from "../../services/v060Bridge";
import type { DbQueryRequest } from "../../types/protocols";
import type { SchemaFieldType, SchemaModelDef } from "../../types/v050";
import type { DbIntrospectResult, DbTableSchema } from "../../types/v060";

export interface DbSchemaBrowserDrawerProps {
  dict: I18nDict;
  request: DbQueryRequest;
  onSelectQuery: (sql: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function mapSqlTypeToSchemaField(dataType: string): SchemaFieldType {
  const low = dataType.toLowerCase();
  if (/int|serial|bigint|smallint|tinyint/.test(low)) return "integer";
  if (/float|double|dec|num|real|money/.test(low)) return "number";
  if (/bool|bit/.test(low)) return "boolean";
  if (/json|map|struct|object|bson/.test(low)) return "object";
  if (/array|\[\]/.test(low)) return "array";
  return "string";
}

export function DbSchemaBrowserDrawer({ dict, request, onSelectQuery, onNotify, onClose }: DbSchemaBrowserDrawerProps) {
  const titleId = useId();
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<DbIntrospectResult | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [savingTable, setSavingTable] = useState<string | null>(null);

  const loadSchema = useCallback(async () => {
    setLoading(true);
    setErrMsg(null);
    try {
      const res = await dbIntrospectSchema(request);
      setResult(res);
      if (!res.ok && res.error) setErrMsg(res.error);
      if (res.tables.length > 0 && res.tables.length <= 5) {
        const initExp: Record<string, boolean> = {};
        for (const t of res.tables) initExp[`${t.schema}.${t.name}`] = true;
        setExpanded(initExp);
      }
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [request]);

  useEffect(() => { void loadSchema(); }, [loadSchema]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const filteredTables = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = result?.tables ?? [];
    return q ? list.filter((t) => t.name.toLowerCase().includes(q) || t.schema.toLowerCase().includes(q)) : list;
  }, [result, filter]);

  const handleSaveModel = async (table: DbTableSchema) => {
    const key = `${table.schema}.${table.name}`;
    setSavingTable(key);
    try {
      const slug = table.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "table";
      const model: SchemaModelDef = {
        id: `schema-db-${slug}-${Date.now().toString(36)}`,
        name: table.name,
        description: `Reversed from ${request.engine} (${request.database || table.schema || "default"})`,
        fields: table.columns.map((c) => ({
          name: c.name,
          type: mapSqlTypeToSchemaField(c.dataType),
          required: !c.nullable,
          description: c.isPrimaryKey ? `PK · ${c.dataType}` : c.dataType,
        })),
        updatedAt: Date.now(),
      };
      await saveWorkspaceAsset<SchemaModelDef>("schema_models", model.id, model);
      onNotify(tr(dict, "dbSchemaSavedModel", `Saved "${table.name}" as Schema Model`));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setSavingTable(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-md h-full border-l border-slate-700 bg-slate-900 shadow-2xl flex flex-col text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Database className="w-4 h-4 text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "dbSchemaBrowserTitle", "Database Schema Browser")}</h3>
              <div className="text-[10px] font-mono text-slate-400 truncate">{request.engine} · {request.host}:{request.port}{request.database ? ` / ${request.database}` : ""}</div>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button type="button" disabled={loading} onClick={() => void loadSchema()} title={tr(dict, "refresh", "Refresh")} className="p-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500 disabled:opacity-40 cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin text-indigo-400" : ""}`} />
            </button>
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/50 flex items-center gap-2">
          <div className="flex-1 flex items-center gap-1.5 px-2 h-7 rounded border border-slate-700 bg-slate-950 focus-within:border-indigo-500">
            <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={tr(dict, "dbSchemaFilterTables", "Filter tables...")} className="flex-1 bg-transparent text-xs text-slate-100 outline-none" />
          </div>
          {result && <span className="text-[10px] font-mono text-slate-400 shrink-0">{filteredTables.length} {tr(dict, "dbSchemaTablesCount", "tables")}</span>}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              <span>{tr(dict, "dbSchemaLoading", "Introspecting database schema...")}</span>
            </div>
          ) : errMsg ? (
            <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>
          ) : filteredTables.length === 0 ? (
            <div className="py-10 text-center text-slate-500">{tr(dict, "dbSchemaEmpty", "No tables found in this database.")}</div>
          ) : (
            filteredTables.map((t) => {
              const key = `${t.schema}.${t.name}`;
              const isOpen = Boolean(expanded[key]);
              return (
                <div key={key} className="rounded-lg border border-slate-800 bg-slate-950/70 overflow-hidden">
                  <div className="px-2.5 py-2 flex items-center justify-between gap-1.5 hover:bg-slate-900/70">
                    <button type="button" onClick={() => setExpanded((p) => ({ ...p, [key]: !p[key] }))} className="flex items-center gap-1.5 min-w-0 text-left flex-1 cursor-pointer">
                      {isOpen ? <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                      <Table2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="font-mono font-semibold text-slate-100 truncate">{t.name}</span>
                      <span className="text-[10px] text-slate-500 font-mono shrink-0">({t.columns.length})</span>
                    </button>
                    <div className="flex items-center gap-1 shrink-0">
                      <button type="button" onClick={() => onSelectQuery(`SELECT * FROM ${t.name} LIMIT 50;`)} title={tr(dict, "dbSchemaQuickSelect", "SELECT * LIMIT 50")} className="px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 text-indigo-300 hover:border-indigo-500 inline-flex items-center gap-1 text-[10px] cursor-pointer">
                        <Play className="w-2.5 h-2.5" /><span>SQL</span>
                      </button>
                      <button type="button" disabled={savingTable === key} onClick={() => void handleSaveModel(t)} title={tr(dict, "dbSchemaSaveModelBtn", "Save as Schema Model")} className="px-1.5 py-0.5 rounded border border-emerald-500/40 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-40 inline-flex items-center gap-1 text-[10px] cursor-pointer">
                        {savingTable === key ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <BookmarkPlus className="w-2.5 h-2.5" />}
                        <span>{tr(dict, "dbSchemaSaveModelShort", "Save Model")}</span>
                      </button>
                    </div>
                  </div>
                  {isOpen && (
                    <div className="border-t border-slate-800/80 divide-y divide-slate-800/50">
                      {t.columns.length === 0 ? (
                        <div className="px-3 py-2 text-[10px] text-slate-500 italic">{tr(dict, "dbSchemaNoCols", "No column metadata returned.")}</div>
                      ) : t.columns.map((c) => (
                        <div key={c.name} className="px-3 py-1.5 flex items-center justify-between gap-2 font-mono text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {c.isPrimaryKey && <span className="px-1 py-0.2 rounded bg-amber-950 border border-amber-500/40 text-amber-300 text-[9px] font-bold inline-flex items-center gap-0.5 shrink-0"><KeyRound className="w-2.5 h-2.5" />PK</span>}
                            <span className="text-slate-200 truncate">{c.name}</span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-indigo-300 text-[10px]">{c.dataType}</span>
                            <span className={`text-[9px] px-1 rounded ${c.nullable ? "bg-slate-800 text-slate-400" : "bg-slate-900 text-slate-500 border border-slate-800"}`}>{c.nullable ? "NULL" : "NOT NULL"}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {result?.summary && (
          <div className="px-3 py-2 border-t border-slate-800 bg-slate-950/80 text-[10px] font-mono text-slate-400 flex items-center justify-between gap-2">
            <span className="truncate">{result.summary}</span>
            <span className="shrink-0 text-indigo-300">{result.durationMs} ms</span>
          </div>
        )}
      </div>
    </div>
  );
}
