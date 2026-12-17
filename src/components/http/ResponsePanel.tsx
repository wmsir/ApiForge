import { CheckCircle2, Search, ShieldAlert, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { HttpResponseData } from "../../types/api";
import { filterLines, formatBytes, formatJsonSafe, formatMs, statusBadgeClass } from "../../utils/format";

interface ResponsePanelProps {
  dict: I18nDict;
  response: HttpResponseData | null;
  error: string | null;
  loading: boolean;
}

export function ResponsePanel({ dict, response, error, loading }: ResponsePanelProps) {
  const [tab, setTab] = useState<"pretty" | "headers" | "assertions" | "raw">("pretty");
  const [search, setSearch] = useState("");

  const formatted = useMemo(() => {
    if (!response) return { formatted: "", isJson: false };
    return formatJsonSafe(response.body);
  }, [response]);

  const displayedPretty = useMemo(
    () => filterLines(formatted.formatted, search),
    [formatted.formatted, search]
  );

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-400">
        {dict.sending}
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4">
        <div className="p-3 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono">
          {error}
        </div>
      </div>
    );
  }

  if (!response) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-slate-500 px-6 text-center">
        {dict.noResponseYet}
      </div>
    );
  }

  const passedCount = response.assertions.filter((a) => a.passed).length;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1">
          {(["pretty", "headers", "assertions", "raw"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                tab === t
                  ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              {t === "pretty"
                ? dict.respPretty
                : t === "headers"
                  ? `${dict.respHeaders} (${response.headers.length})`
                  : t === "assertions"
                    ? `${dict.respAssertions} (${passedCount}/${response.assertions.length})`
                    : dict.respRaw}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs font-mono">
          <span className={`px-2 py-0.5 rounded border font-semibold ${statusBadgeClass(response.status)}`}>
            {response.status} {response.statusText}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
            {formatMs(response.durationMs)}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
            {formatBytes(response.sizeBytes)}
          </span>
        </div>
      </div>

      {tab === "pretty" && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="px-3 py-1.5 border-b border-slate-800/80 flex items-center gap-2">
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={dict.searchBody}
              className="flex-1 bg-transparent text-xs text-slate-200 outline-none"
            />
            {formatted.isJson && (
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-400">
                JSON
              </span>
            )}
          </div>
          <pre className="flex-1 overflow-auto p-3 text-xs font-mono text-slate-200 leading-relaxed whitespace-pre-wrap break-all">
            {displayedPretty || "(empty)"}
          </pre>
        </div>
      )}

      {tab === "headers" && (
        <div className="flex-1 overflow-auto p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] text-amber-400 bg-amber-950/60 border border-amber-500/30 rounded-md px-2.5 py-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{dict.redactedHint}</span>
          </div>
          <table className="w-full text-xs font-mono border-collapse">
            <tbody>
              {response.headers.map((h, idx) => (
                <tr key={idx} className="border-b border-slate-800/70">
                  <td className="py-1.5 pr-3 text-indigo-400 font-medium whitespace-nowrap">
                    {h.key}
                  </td>
                  <td className="py-1.5 text-slate-200 break-all">{h.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "assertions" && (
        <div className="flex-1 overflow-auto p-3 space-y-1.5">
          {response.assertions.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-6">No assertions configured</div>
          ) : (
            response.assertions.map((a) => (
              <div
                key={a.ruleId}
                className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 text-xs ${
                  a.passed
                    ? "bg-emerald-950/50 border-emerald-500/30 text-emerald-300"
                    : "bg-rose-950/50 border-rose-500/30 text-rose-300"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {a.passed ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                  ) : (
                    <XCircle className="w-4 h-4 shrink-0 text-rose-400" />
                  )}
                  <span className="font-mono font-semibold">{a.kind}</span>
                  {a.target && <span className="font-mono text-slate-300">[{a.target}]</span>}
                  <span className="text-slate-400 truncate">
                    expected: {a.expected || "(exists)"} · actual: {a.actual}
                  </span>
                </div>
                <span className="font-mono font-bold text-[11px]">
                  {a.passed ? dict.passed : dict.failed}
                </span>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "raw" && (
        <pre className="flex-1 overflow-auto p-3 text-xs font-mono text-slate-300 whitespace-pre-wrap break-all">
          {response.body}
        </pre>
      )}
    </div>
  );
}
