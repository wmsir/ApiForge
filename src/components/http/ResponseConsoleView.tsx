import { ArrowRightLeft, ShieldCheck } from "lucide-react";
import type { I18nDict, Locale } from "../../i18n";
import type { HttpResponseData } from "../../types/api";
import { formatBytes, formatMs, statusBadgeClass } from "../../utils/format";

interface ResponseConsoleViewProps {
  dict: I18nDict;
  locale: Locale;
  response: HttpResponseData;
}

export function ResponseConsoleView({ dict, locale, response }: ResponseConsoleViewProps) {
  const sentHeaders = response.sentHeaders ?? [];

  return (
    <div className="flex-1 overflow-auto p-3 space-y-3 text-xs">
      <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-mono">
            <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 font-bold">
              {response.sentMethod || "HTTP"}
            </span>
            <span className={`px-1.5 py-0.5 rounded border font-semibold ${statusBadgeClass(response.status)}`}>
              {response.status} {response.statusText}
            </span>
            {response.redirected && (
              <span className="px-1.5 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-500/30 inline-flex items-center gap-1">
                <ArrowRightLeft className="w-3 h-3" />
                <span>{dict.wireRedirected}</span>
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px] text-slate-400">
            <span>{formatMs(response.durationMs, locale)}</span>
            <span>·</span>
            <span>{formatBytes(response.sizeBytes, locale)}</span>
          </div>
        </div>
        <div className="font-mono text-[11px] text-slate-300 break-all">{response.finalUrl}</div>
      </div>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
          <span>
            {dict.wireSentHeaders} ({sentHeaders.length})
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-400 font-normal">
            <ShieldCheck className="w-3 h-3" />
            <span>{dict.wireRedactedHint}</span>
          </span>
        </div>
        {sentHeaders.length === 0 ? (
          <div className="text-[11px] text-slate-500">{dict.emptyPlaceholder}</div>
        ) : (
          <div className="rounded-lg border border-slate-800 bg-slate-950/80 divide-y divide-slate-800/80 font-mono">
            {sentHeaders.map((h, i) => (
              <div key={`${h.key}-${i}`} className="px-2.5 py-1.5 grid grid-cols-12 gap-2">
                <span className="col-span-4 text-indigo-400 break-all">{h.key}</span>
                <span className="col-span-8 text-slate-200 break-all">{h.value}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-1.5">
        <div className="text-[11px] font-semibold text-slate-300">
          {dict.respHeaders} ({response.headers.length})
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950/80 divide-y divide-slate-800/80 font-mono">
          {response.headers.map((h, i) => (
            <div key={`${h.key}-${i}`} className="px-2.5 py-1.5 grid grid-cols-12 gap-2">
              <span className="col-span-4 text-emerald-400 break-all">{h.key}</span>
              <span className="col-span-8 text-slate-200 break-all">{h.value}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
