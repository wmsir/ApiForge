import { Blocks, Sparkles } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type { PluginUiWidget } from "../../types/v040";

export interface PluginInsightsTabProps {
  dict: I18nDict;
  widgets: PluginUiWidget[];
  onOpenPlugins?: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function badgeToneCls(tone?: "emerald" | "amber" | "rose" | "indigo" | "slate"): string {
  if (tone === "emerald") return "bg-emerald-950 text-emerald-300 border-emerald-500/40";
  if (tone === "amber") return "bg-amber-950 text-amber-300 border-amber-500/40";
  if (tone === "rose") return "bg-rose-950 text-rose-300 border-rose-500/40";
  if (tone === "indigo") return "bg-indigo-950 text-indigo-300 border-indigo-500/40";
  return "bg-slate-800 text-slate-300 border-slate-700";
}

function collectColumns(rows: Record<string, string>[]): string[] {
  const seen = new Set<string>();
  const cols: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) { seen.add(key); cols.push(key); }
    }
  }
  return cols;
}

export function PluginInsightsTab({ dict, widgets, onOpenPlugins }: PluginInsightsTabProps) {
  if (widgets.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-xs space-y-3">
        <div className="w-10 h-10 rounded-xl border border-slate-800 bg-slate-900 flex items-center justify-center"><Sparkles className="w-5 h-5 text-indigo-400" /></div>
        <div className="text-sm font-semibold text-slate-200">{tr(dict, "pluginInsightsEmptyTitle", "No plugin insights for this response")}</div>
        <p className="max-w-md text-slate-400 leading-relaxed">{tr(dict, "pluginInsightsEmptyHint", "Enable security, performance, or schema inspector plugins to automatically render live audit cards here after every response.")}</p>
        {onOpenPlugins && (
          <button type="button" onClick={onOpenPlugins} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            <Blocks className="w-3.5 h-3.5" /><span>{tr(dict, "pluginInsightsOpenBtn", "Open Plugins Marketplace")}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs">
      <div className="px-3 py-2 border-b border-slate-800/80 bg-slate-900/50 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-slate-200">
          <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
          <span>{tr(dict, "pluginInsightsTitle", "Plugin Insights")}</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-300">{widgets.length}</span>
        </div>
        {onOpenPlugins && (
          <button type="button" onClick={onOpenPlugins} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            <Blocks className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "pluginInsightsManageBtn", "Manage Plugins")}</span>
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-3 grid grid-cols-1 lg:grid-cols-2 gap-3 content-start">
        {widgets.map((w, idx) => {
          const rows = w.rows ?? [];
          const cols = rows.length > 0 ? collectColumns(rows) : [];
          return (
            <article key={`${w.pluginId}-${w.title}-${idx}`} className="p-3 rounded-xl border border-slate-800 bg-slate-900/70 space-y-2.5">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-[10px] font-mono text-indigo-400 truncate">{w.pluginName}</div>
                  <h4 className="text-xs font-semibold text-slate-100 truncate">{w.title}</h4>
                </div>
                {w.badges && w.badges.length > 0 && (
                  <div className="flex items-center gap-1 flex-wrap">
                    {w.badges.map((b, bIdx) => (
                      <span key={`${b.label}-${bIdx}`} className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${badgeToneCls(b.tone)}`}>{b.label}</span>
                    ))}
                  </div>
                )}
              </div>
              {w.metrics && w.metrics.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {w.metrics.map((m, mIdx) => (
                    <div key={`${m.label}-${mIdx}`} className="px-2 py-1.5 rounded-lg border border-slate-800 bg-slate-950/80">
                      <div className="text-[10px] text-slate-400 truncate">{m.label}</div>
                      <div className="font-mono text-xs font-semibold text-slate-100 truncate">{m.value}</div>
                    </div>
                  ))}
                </div>
              )}
              {rows.length > 0 && cols.length > 0 && (
                <div className="rounded-lg border border-slate-800 overflow-x-auto">
                  <table className="w-full text-[11px] font-mono border-collapse">
                    <thead><tr className="bg-slate-950 text-slate-400 border-b border-slate-800 text-left">{cols.map((col) => <th key={col} className="px-2 py-1 font-medium capitalize">{col}</th>)}</tr></thead>
                    <tbody>
                      {rows.map((row, rIdx) => (
                        <tr key={rIdx} className="border-b last:border-b-0 border-slate-800/70 bg-slate-950/50">{cols.map((col) => <td key={col} className="px-2 py-1 text-slate-200 break-all">{row[col] ?? "-"}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {w.markdown?.trim() && <p className="p-2 rounded-lg border border-slate-800/80 bg-slate-950/60 text-[11px] text-slate-300 whitespace-pre-wrap leading-relaxed">{w.markdown}</p>}
            </article>
          );
        })}
      </div>
    </div>
  );
}
