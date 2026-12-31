import { AlertTriangle, CheckCircle2, CloudDownload, GitMerge, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { syncRemoteSpec } from "../../services/v070Bridge";
import type { CollectionFile, KeyValueItem } from "../../types/api";
import type { SpecSyncResult, SpecSyncStrategy } from "../../types/v070";

export interface SpecAutoSyncCardProps {
  dict: I18nDict;
  activeCol?: CollectionFile | null;
  initialUrl?: string;
  onMergedCollection?: (col: CollectionFile, result: SpecSyncResult) => void;
  onNotify?: (msg: string) => void;
}

const INP = "w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

const STRATEGIES: Array<{ id: SpecSyncStrategy; labelKey: string; labelFb: string; descFb: string }> = [
  { id: "keep_custom", labelKey: "specSyncKeepCustom", labelFb: "Keep Custom (3-Way)", descFb: "Merge new paths & preserve local headers/scripts" },
  { id: "add_only", labelKey: "specSyncAddOnly", labelFb: "Add Only", descFb: "Only append newly discovered endpoints" },
  { id: "overwrite", labelKey: "specSyncOverwrite", labelFb: "Overwrite", descFb: "Replace matching endpoints with remote spec" },
];

export function SpecAutoSyncCard({
  dict, activeCol, initialUrl = "", onMergedCollection, onNotify,
}: SpecAutoSyncCardProps) {
  const [specUrl, setSpecUrl] = useState(initialUrl);
  const [authHeader, setAuthHeader] = useState("");
  const [strategy, setStrategy] = useState<SpecSyncStrategy>("keep_custom");
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState<SpecSyncResult | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleSync = async () => {
    const trimmedUrl = specUrl.trim();
    if (syncing || !trimmedUrl) return;
    setSyncing(true);
    setErrMsg(null);
    try {
      const headers: KeyValueItem[] = [];
      if (authHeader.trim()) {
        const sep = authHeader.indexOf(":");
        if (sep > 0) {
          headers.push({
            key: authHeader.slice(0, sep).trim(),
            value: authHeader.slice(sep + 1).trim(),
            enabled: true,
          });
        } else {
          headers.push({ key: "Authorization", value: authHeader.trim(), enabled: true });
        }
      }
      const res = await syncRemoteSpec({
        url: trimmedUrl,
        strategy,
        existingCollectionJson: activeCol ? JSON.stringify(activeCol) : undefined,
        headers: headers.length ? headers : undefined,
      });
      setResult(res);
      if (!res.ok) {
        setErrMsg(res.error || res.summary || tr(dict, "specSyncFailed", "Remote spec sync failed."));
        return;
      }
      if (res.mergedCollection) {
        onMergedCollection?.(res.mergedCollection, res);
      }
      onNotify?.(res.summary);
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-950/70 space-y-3 text-xs text-slate-100">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <CloudDownload className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "specSyncTitle", "Remote OpenAPI / Swagger Auto-Sync")}</span>
        </div>
        {activeCol && (
          <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-slate-400">
            {activeCol.name} ({activeCol.requests.length})
          </span>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            value={specUrl}
            onChange={(e) => setSpecUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleSync(); } }}
            placeholder="https://api.example.com/openapi.json"
            className={`${INP} font-mono flex-1`}
          />
          <button
            type="button"
            disabled={syncing || !specUrl.trim()}
            onClick={() => void handleSync()}
            className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            {syncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{tr(dict, "specSyncNowBtn", "Sync Now")}</span>
          </button>
        </div>

        <input
          value={authHeader}
          onChange={(e) => setAuthHeader(e.target.value)}
          placeholder={tr(dict, "specSyncAuthPh", "Optional header (e.g. Bearer <token> or X-API-Key: <key>)")}
          className={`${INP} font-mono`}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        {STRATEGIES.map((st) => {
          const active = strategy === st.id;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => setStrategy(st.id)}
              className={`p-2 rounded-lg border text-left transition-colors cursor-pointer ${
                active
                  ? "border-indigo-500 bg-indigo-950/60 text-indigo-100"
                  : "border-slate-800 bg-slate-900/50 text-slate-300 hover:border-slate-700"
              }`}
            >
              <div className="font-semibold inline-flex items-center gap-1.5">
                <GitMerge className={`w-3.5 h-3.5 ${active ? "text-indigo-400" : "text-slate-500"}`} />
                <span>{tr(dict, st.labelKey, st.labelFb)}</span>
              </div>
              <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">{st.descFb}</div>
            </button>
          );
        })}
      </div>

      {errMsg && (
        <div className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] inline-flex items-center gap-2 w-full">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="break-all">{errMsg}</span>
        </div>
      )}

      {result && result.ok && (
        <div className="space-y-2 pt-1 border-t border-slate-800">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-emerald-300 inline-flex items-center gap-1.5 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{result.summary}</span>
            </span>
            <div className="flex items-center gap-1.5 font-mono text-[11px] flex-wrap">
              <span className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-950 text-emerald-300">+{result.added} Added</span>
              <span className="px-2 py-0.5 rounded border border-sky-500/40 bg-sky-950 text-sky-300">~{result.updated} Updated</span>
              <span className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300">={result.preserved} Preserved</span>
              <span className="px-2 py-0.5 rounded border border-rose-500/40 bg-rose-950 text-rose-300">-{result.removed} Removed</span>
            </div>
          </div>

          {result.diffLines.length > 0 && (
            <div className="max-h-40 overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/70 p-2 font-mono text-[11px] space-y-0.5">
              {result.diffLines.map((line, idx) => {
                const cls = line.startsWith("+")
                  ? "text-emerald-300"
                  : line.startsWith("-")
                    ? "text-rose-300"
                    : line.startsWith("~")
                      ? "text-sky-300"
                      : "text-slate-400";
                return <div key={idx} className={`${cls} truncate`}>{line}</div>;
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
