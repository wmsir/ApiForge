import { Check, Copy, Database, FolderTree, Loader2, Play, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { dbExecuteQuery } from "../../services/protocolBridge";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { sshTunnelList } from "../../services/v050Bridge";
import { executeOracleNativeSql, executeSqliteNative } from "../../services/v080Bridge";
import type { DbEngine, DbQueryRequest, DbQueryResponse } from "../../types/protocols";
import type { SshTunnelStatus } from "../../types/v050";
import { DbProToolsDrawer } from "./DbProToolsDrawer";
import { DbSchemaBrowserDrawer } from "./DbSchemaBrowserDrawer";
import { DevToolsDubboPanel, DevToolsKafkaPanel } from "./DevToolsExtraProtocols";

export interface DevToolsDbTabProps {
  dict: I18nDict;
  onNotify: (msg: string) => void;
}

type ToolkitDbEngine = DbEngine | "dubbo";

const ENGINES: readonly { id: ToolkitDbEngine; label: string; defaultPort: number; defaultCmd: string }[] = [
  { id: "redis", label: "Redis", defaultPort: 6379, defaultCmd: "PING" },
  { id: "mysql", label: "MySQL", defaultPort: 3306, defaultCmd: "SELECT 1;" },
  { id: "postgres", label: "PostgreSQL", defaultPort: 5432, defaultCmd: "SELECT 1;" },
  { id: "sqlite", label: "SQLite", defaultPort: 0, defaultCmd: "SELECT name FROM sqlite_master WHERE type='table';" },
  { id: "clickhouse", label: "ClickHouse", defaultPort: 8123, defaultCmd: "SELECT version() AS version, 1 AS ok" },
  { id: "mssql", label: "SQL Server", defaultPort: 1433, defaultCmd: "SELECT @@VERSION AS version;" },
  { id: "oracle", label: "Oracle", defaultPort: 1521, defaultCmd: "SELECT 1 AS ok FROM DUAL" },
  { id: "mongodb", label: "MongoDB", defaultPort: 27017, defaultCmd: '{"ping": 1}' },
  { id: "kafka", label: "Kafka", defaultPort: 9092, defaultCmd: "" },
  { id: "dubbo", label: "Dubbo2", defaultPort: 20880, defaultCmd: "" },
];

const REDIS_QUICK_CMDS = ["PING", "INFO server", "KEYS *", "GET key"] as const;
const tr = (dict: I18nDict, key: string, fallback: string): string => (dict as Record<string, string>)[key] || fallback;

export function DevToolsDbTab({ dict, onNotify }: DevToolsDbTabProps) {
  const [engine, setEngine] = useState<ToolkitDbEngine>("redis");
  const [host, setHost] = useState("127.0.0.1");
  const [port, setPort] = useState(6379);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [database, setDatabase] = useState("0");
  const [command, setCommand] = useState("PING");
  const [useTls, setUseTls] = useState(false);
  const [verifyTls, setVerifyTls] = useState(true);
  const [tunnels, setTunnels] = useState<SshTunnelStatus[]>([]);
  const [selectedTunnelId, setSelectedTunnelId] = useState("");
  const [showSchemaBrowser, setShowSchemaBrowser] = useState(false);
  const [showProTools, setShowProTools] = useState(false);
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<DbQueryResponse | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void sshTunnelList().then((list) => setTunnels(list.filter((t) => t.running))).catch(() => {});
    return () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); };
  }, []);

  const activeTunnel = tunnels.find((t) => t.id === selectedTunnelId) ?? null;

  const handleEngineChange = (nextEngine: ToolkitDbEngine) => {
    const spec = ENGINES.find((item) => item.id === nextEngine);
    setEngine(nextEngine);
    if (spec) { setPort(spec.defaultPort); setCommand(spec.defaultCmd); }
    setDatabase(
      nextEngine === "redis" ? "0" : nextEngine === "mongodb" ? "admin" : nextEngine === "sqlite" ? ":memory:" : nextEngine === "clickhouse" ? "default" : nextEngine === "mssql" ? "master" : nextEngine === "oracle" ? "ORCL" : ""
    );
    setErrMsg(null);
  };

  const buildRequest = (cmdOverride?: string): DbQueryRequest => {
    const routedHost = engine === "sqlite" ? (database.trim() || host.trim()) : activeTunnel ? "127.0.0.1" : host.trim();
    const routedPort = engine === "sqlite" ? 0 : activeTunnel ? activeTunnel.localPort : Math.min(65535, Math.max(1, port || 6379));
    return {
      engine,
      host: routedHost,
      port: routedPort,
      username: username.trim() || undefined,
      password: password || undefined,
      database: database.trim() || undefined,
      command: (cmdOverride ?? command).trim(),
      useTls: (engine === "mysql" || engine === "postgres" || engine === "clickhouse" || engine === "mssql" || engine === "oracle") ? useTls : false,
      verifyTls,
    };
  };

  const handleExecute = async (overrideCmd?: string) => {
    if (busy || (engine !== "sqlite" && !activeTunnel && !host.trim())) return;
    if (overrideCmd !== undefined) setCommand(overrideCmd);
    setBusy(true);
    setErrMsg(null);
    try {
      const req = buildRequest(overrideCmd);
      let res: DbQueryResponse;
      if (engine === "sqlite") {
        const nat = await executeSqliteNative({ dbPath: req.database || req.host || ":memory:", sql: req.command, limit: 200, offset: 0, readOnly: false });
        res = { ok: nat.ok, engine: "sqlite", durationMs: nat.durationMs, banner: `SQLite (${nat.mode})`, result: { columns: nat.columns, rows: nat.rows, rowsAffected: nat.rowsAffected }, rawText: JSON.stringify(nat.rows.length ? nat.rows : { rowsAffected: nat.rowsAffected }, null, 2), error: nat.error ?? undefined };
      } else if (engine === "oracle") {
        res = await executeOracleNativeSql({ host: req.host, port: req.port || 1521, serviceName: req.database || "ORCL", username: req.username || "", password: req.password || "", sql: req.command, useOrdsFallback: true });
      } else {
        res = await dbExecuteQuery(req);
      }
      setResponse(res);
      if (!res.ok && res.error) setErrMsg(res.error);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      setResponse(null);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const formattedOutput = response ? response.rawText || JSON.stringify(response.result, null, 2) : "";
  const canBrowseSchema = engine !== "redis" && engine !== "kafka" && engine !== "dubbo";

  const handleCopyResult = () => {
    if (!formattedOutput) return;
    void copyTextToClipboard(formattedOutput)
      .then(() => {
        setCopied(true);
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
        onNotify(dict.copied);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };

  return (
    <div className="space-y-3.5 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {ENGINES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => handleEngineChange(item.id)}
              className={`px-2.5 py-1 rounded-md border font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                engine === item.id ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"
              }`}
            >
              <Database className="w-3.5 h-3.5" /><span>{item.label}</span>
            </button>
          ))}
        </div>
        <span className="text-[11px] text-slate-400">
          {engine === "redis" ? tr(dict, "dbRedisHint", "Run Redis RESP2 commands directly over local/remote TCP")
            : engine === "sqlite" ? tr(dict, "dbSqliteHint", "Run SQL against a local SQLite .db file or :memory:")
            : engine === "clickhouse" ? tr(dict, "dbClickHouseHint", "Execute ClickHouse SQL over HTTP/HTTPS with tabular output")
            : engine === "mongodb" ? tr(dict, "dbMongoHint", "Run MongoDB JSON commands (ping, find, listCollections) via BSON OP_MSG")
            : engine === "kafka" ? tr(dict, "dbKafkaHint", "Inspect Kafka cluster metadata, produce records, or consume messages")
            : engine === "dubbo" ? tr(dict, "dbDubboHint", "Invoke Apache Dubbo2 RPC services over binary TCP with JSON arguments")
            : tr(dict, "dbSqlHint", "Execute live SQL queries directly over TCP/TLS and inspect result tables")}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
        {engine !== "sqlite" && (
          <>
            <label className="sm:col-span-5 space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "dbHostLabel", "Host")}</span>
              <input value={activeTunnel ? "127.0.0.1" : host} disabled={Boolean(activeTunnel)} onChange={(e) => setHost(e.target.value)} placeholder="127.0.0.1" className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 disabled:opacity-60 outline-none focus:border-indigo-500" />
            </label>
            <label className="sm:col-span-2 space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "dbPortLabel", "Port")}</span>
              <input type="number" min={1} max={65535} value={activeTunnel ? activeTunnel.localPort : port} disabled={Boolean(activeTunnel)} onChange={(e) => setPort(Number(e.target.value) || 0)} className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 disabled:opacity-60 outline-none focus:border-indigo-500" />
            </label>
          </>
        )}
        {engine !== "kafka" && engine !== "dubbo" && engine !== "sqlite" && (
          <label className="sm:col-span-3 space-y-1">
            <span className="block text-[11px] text-slate-400">{dict.authPassword}</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={tr(dict, "dbOptionalPlaceholder", "Optional")} className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
          </label>
        )}
        {engine !== "kafka" && engine !== "dubbo" && (
          <label className={engine === "sqlite" ? "sm:col-span-12 space-y-1" : "sm:col-span-2 space-y-1"}>
            <span className="block text-[11px] text-slate-400">
              {engine === "redis" ? tr(dict, "dbIndexLabel", "DB Index") : engine === "sqlite" ? tr(dict, "dbSqliteFileLabel", "SQLite File Path (or :memory:)") : tr(dict, "dbNameLabel", "Database")}
            </span>
            <input value={database} onChange={(e) => setDatabase(e.target.value)} placeholder={engine === "sqlite" ? "/path/to/app.db or :memory:" : engine === "redis" ? "0" : "default"} className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
          </label>
        )}
      </div>

      {engine === "kafka" && <DevToolsKafkaPanel dict={dict} host={activeTunnel ? "127.0.0.1" : host} port={activeTunnel ? activeTunnel.localPort : (port || 9092)} onNotify={onNotify} />}
      {engine === "dubbo" && <DevToolsDubboPanel dict={dict} host={activeTunnel ? "127.0.0.1" : host} port={activeTunnel ? activeTunnel.localPort : (port || 20880)} onNotify={onNotify} />}

      {engine !== "kafka" && engine !== "dubbo" && (
        <div className="flex items-end gap-3 flex-wrap">
          {(engine === "mysql" || engine === "postgres" || engine === "clickhouse" || engine === "mssql" || engine === "oracle") && (
            <>
              <label className="block space-y-1">
                <span className="block text-[11px] text-slate-400">{dict.authUsername}</span>
                <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder={engine === "postgres" ? "postgres" : engine === "mssql" ? "sa" : engine === "oracle" ? "system" : engine === "clickhouse" ? "default" : "root"} className="w-44 px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
              </label>
              <label className="inline-flex items-center gap-1.5 h-8 text-slate-300 cursor-pointer">
                <input type="checkbox" checked={useTls} onChange={(e) => setUseTls(e.target.checked)} className="accent-indigo-500" />
                <span>{tr(dict, "dbUseTls", "TLS (SSL)")}</span>
              </label>
              {useTls && (
                <label className="inline-flex items-center gap-1.5 h-8 text-slate-300 cursor-pointer">
                  <input type="checkbox" checked={verifyTls} onChange={(e) => setVerifyTls(e.target.checked)} className="accent-indigo-500" />
                  <span>{dict.reqVerifyTls}</span>
                </label>
              )}
            </>
          )}
          {engine !== "sqlite" && (
            <label className="block space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "dbViaSshTunnel", "Via SSH Tunnel")}</span>
              <select
                value={selectedTunnelId}
                onFocus={() => void sshTunnelList().then((l) => setTunnels(l.filter((t) => t.running))).catch(() => {})}
                onChange={(e) => setSelectedTunnelId(e.target.value)}
                className="px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-200 outline-none focus:border-indigo-500"
              >
                <option value="" className="bg-slate-900">{tr(dict, "dbDirectConn", "Direct Connection")}</option>
                {tunnels.map((t) => (
                  <option key={t.id} value={t.id} className="bg-slate-900">{t.name} (127.0.0.1:{t.localPort} → {t.remoteTarget})</option>
                ))}
              </select>
            </label>
          )}
          {canBrowseSchema && (
            <button
              type="button"
              onClick={() => setShowSchemaBrowser(true)}
              className="h-8 px-2.5 rounded-md border border-indigo-500/50 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>{tr(dict, "dbBrowseSchemaBtn", "Browse Schema")}</span>
            </button>
          )}
        </div>
      )}

      {engine !== "kafka" && engine !== "dubbo" && (
        <div className="space-y-2">
          {engine === "redis" && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] text-slate-400 inline-flex items-center gap-1 mr-0.5"><Terminal className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "dbQuickCommands", "Quick Commands")}:</span></span>
              {REDIS_QUICK_CMDS.map((cmd) => (
                <button key={cmd} type="button" onClick={() => setCommand(cmd)} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 font-mono text-[11px] text-indigo-300 hover:border-indigo-500/60 hover:bg-indigo-950/40 cursor-pointer">{cmd}</button>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleExecute(); } }}
              placeholder={engine === "redis" ? "PING / GET mykey / HGETALL user:1" : engine === "mongodb" ? '{"ping": 1} or {"listCollections": 1}' : "SELECT 1;"}
              className="flex-1 px-3 py-1.5 font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
            <button type="button" disabled={busy || (engine !== "sqlite" && !activeTunnel && !host.trim())} onClick={() => void handleExecute()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer">
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "dbExecuteBtn", "Execute")}</span>
            </button>
          </div>
        </div>
      )}

      {engine !== "kafka" && engine !== "dubbo" && errMsg && (
        <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>
      )}

      {engine !== "kafka" && engine !== "dubbo" && response && (
        <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
          <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap text-[11px] font-mono">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`px-1.5 py-0.5 rounded font-semibold ${response.ok ? "bg-emerald-950 text-emerald-400 border border-emerald-500/40" : "bg-rose-950 text-rose-400 border border-rose-500/40"}`}>{response.ok ? dict.passed : dict.failed}</span>
              <span className="text-slate-300">{response.banner}</span>
              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-indigo-300">{response.durationMs} ms</span>
            </div>
            <button type="button" onClick={handleCopyResult} className="text-indigo-400 hover:underline inline-flex items-center gap-1 font-sans cursor-pointer">
              {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{copied ? dict.copied : dict.copyCode}</span>
            </button>
            <button type="button" onClick={() => setShowProTools(true)} className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white font-sans cursor-pointer">
              {tr(dict, "dbProToolsBtn", "Pro Tools (Export / Tail / Pipeline)")}
            </button>
          </div>
          {(() => {
            const resObj = response.result && typeof response.result === "object" && !Array.isArray(response.result) ? (response.result as Record<string, unknown>) : null;
            const cols = Array.isArray(resObj?.columns) ? (resObj.columns as string[]) : [];
            const rows = Array.isArray(resObj?.rows) ? (resObj.rows as Record<string, unknown>[]) : [];
            if (cols.length > 0) {
              return (
                <div className="overflow-auto max-h-64">
                  <table className="w-full text-left border-collapse text-[11px] font-mono">
                    <thead><tr className="bg-slate-900 border-b border-slate-800 text-indigo-300">{cols.map((c) => <th key={c} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">{c}</th>)}</tr></thead>
                    <tbody>
                      {rows.map((row, idx) => (
                        <tr key={idx} className="border-b border-slate-800/60 hover:bg-slate-900/60 text-slate-200">
                          {cols.map((c) => {
                            const v = Array.isArray(row) ? row[cols.indexOf(c)] : row?.[c];
                            return <td key={c} className="px-2.5 py-1 whitespace-nowrap max-w-64 truncate">{v === null || v === undefined ? "NULL" : typeof v === "object" ? JSON.stringify(v) : String(v)}</td>;
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            }
            return <pre className="p-3 text-[11px] font-mono text-emerald-300 overflow-auto max-h-64 whitespace-pre-wrap break-all">{formattedOutput || dict.emptyValue}</pre>;
          })()}
        </div>
      )}

      {showSchemaBrowser && (
        <DbSchemaBrowserDrawer
          dict={dict}
          request={buildRequest()}
          onSelectQuery={(sql) => { setCommand(sql); setShowSchemaBrowser(false); }}
          onNotify={onNotify}
          onClose={() => setShowSchemaBrowser(false)}
        />
      )}

      {showProTools && (
        <DbProToolsDrawer
          dict={dict}
          request={buildRequest()}
          columns={Array.isArray((response?.result as Record<string, unknown> | null)?.columns) ? ((response?.result as Record<string, unknown>).columns as string[]) : []}
          rows={Array.isArray((response?.result as Record<string, unknown> | null)?.rows) ? ((response?.result as Record<string, unknown>).rows as Record<string, unknown>[]) : []}
          onNotify={onNotify}
          onMutationExecuted={setResponse}
          onClose={() => setShowProTools(false)}
        />
      )}
    </div>
  );
}
