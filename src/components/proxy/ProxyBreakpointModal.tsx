import { OctagonAlert, Play, SkipForward, XCircle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { BreakpointDecision, BreakpointPauseEvent, KeyValueItem } from "../../types/api";

interface ProxyBreakpointModalProps {
  dict: I18nDict;
  event: BreakpointPauseEvent;
  queueCount: number;
  onResolve: (decision: BreakpointDecision) => Promise<void>;
}

function headersToText(headers: KeyValueItem[]): string {
  return headers.map((h) => `${h.key}: ${h.value}`).join("\n");
}

function textToHeaders(text: string): KeyValueItem[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const idx = line.indexOf(":");
      if (idx <= 0) return null;
      return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim(), enabled: true };
    })
    .filter((h): h is KeyValueItem => Boolean(h && h.key));
}

export function ProxyBreakpointModal({
  dict,
  event,
  queueCount,
  onResolve,
}: ProxyBreakpointModalProps) {
  const titleId = useId();
  const isResp = event.phase === "response";
  const [method, setMethod] = useState(event.method);
  const [url, setUrl] = useState(event.url);
  const [status, setStatus] = useState(event.status ?? 200);
  const [headersText, setHeadersText] = useState(() => headersToText(event.headers));
  const [body, setBody] = useState(event.body);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMethod(event.method);
    setUrl(event.url);
    setStatus(event.status ?? 200);
    setHeadersText(headersToText(event.headers));
    setBody(event.body);
  }, [event]);

  const submit = async (action: "resume" | "skip" | "abort") => {
    setBusy(true);
    try {
      await onResolve({
        id: event.id,
        action,
        method: !isResp && action === "resume" ? method : null,
        url: !isResp && action === "resume" ? url : null,
        status: isResp && action === "resume" ? status : null,
        headers: action === "resume" ? textToHeaders(headersText) : null,
        body: action === "resume" ? body : null,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-3xl rounded-xl border border-amber-500/50 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 bg-amber-950/30 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <OctagonAlert className="w-4 h-4 text-amber-400" />
            <h3 id={titleId} className="text-sm font-semibold text-amber-200">
              {dict.proxyBreakpointHit}
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
              {event.phase}
            </span>
            {queueCount > 1 && (
              <span className="text-[11px] font-mono text-slate-400">+{queueCount - 1}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit("abort")}
              className="px-2.5 py-1 rounded-md border border-rose-500/50 bg-rose-950/60 text-rose-300 hover:bg-rose-900/60 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{dict.proxyBreakpointAbort}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit("skip")}
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 text-xs inline-flex items-center gap-1 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" />
              <span>{dict.proxyBreakpointSkip}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit("resume")}
              className="px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{dict.proxyBreakpointResume}</span>
            </button>
          </div>
        </div>

        <div className="p-4 overflow-y-auto space-y-3 text-xs">
          <div className="flex items-center gap-2">
            {isResp ? (
              <>
                <label className="text-slate-400 shrink-0">{dict.mockStatus}</label>
                <input
                  type="number"
                  min={100}
                  max={599}
                  value={status}
                  onChange={(e) => setStatus(Number(e.target.value) || 200)}
                  className="w-24 px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
                <span className="font-mono text-slate-400 truncate flex-1">
                  {event.method} {event.url}
                </span>
              </>
            ) : (
              <>
                <select
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                  className="px-2 py-1.5 font-mono font-bold rounded border border-slate-700 bg-slate-950 text-indigo-300"
                >
                  {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map((m) => (
                    <option key={m} value={m} className="bg-slate-900">
                      {m}
                    </option>
                  ))}
                </select>
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
              </>
            )}
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">
              {isResp ? dict.proxyResponseHeaders : dict.proxyRequestHeaders}
            </div>
            <textarea
              rows={5}
              value={headersText}
              onChange={(e) => setHeadersText(e.target.value)}
              className="w-full p-2.5 font-mono text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-semibold text-slate-400">
              {isResp ? dict.proxyResponsePreview : dict.proxyRequestBody}
            </div>
            <textarea
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full p-2.5 font-mono text-xs rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
