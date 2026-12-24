import { Bookmark, Copy, Pin, Server, Trash2 } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { SavedResponseExample } from "../../types/api";
import { statusBadgeClass } from "../../utils/format";

interface ResponseExamplesViewProps {
  dict: I18nDict;
  examples: SavedResponseExample[];
  onPinBaseline: (body: string) => void;
  onCreateMockFromExample?: (ex: SavedResponseExample) => void;
  onDeleteExample?: (id: string) => void;
  onNotify: (msg: string) => void;
}

export function ResponseExamplesView({
  dict,
  examples,
  onPinBaseline,
  onCreateMockFromExample,
  onDeleteExample,
  onNotify,
}: ResponseExamplesViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(examples[0]?.id ?? null);
  const selected = examples.find((e) => e.id === selectedId) ?? examples[0] ?? null;

  if (examples.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-500">
        <Bookmark className="w-6 h-6 text-slate-600" />
        <p>{dict.examplesEmpty}</p>
      </div>
    );
  }

  return (
    <div className="flex-1 grid grid-cols-1 md:grid-cols-12 min-h-0 divide-y md:divide-y-0 md:divide-x divide-slate-800">
      <div className="md:col-span-4 overflow-y-auto p-2 space-y-1 bg-slate-900/40">
        {examples.map((ex) => {
          const active = selected?.id === ex.id;
          return (
            <div
              key={ex.id}
              onClick={() => setSelectedId(ex.id)}
              className={`p-2 rounded-md border text-xs cursor-pointer flex items-center justify-between gap-2 ${
                active
                  ? "border-indigo-500/50 bg-indigo-950/60 text-slate-100"
                  : "border-slate-800 bg-slate-950/50 text-slate-300 hover:border-slate-700"
              }`}
            >
              <div className="min-w-0">
                <div className="font-medium truncate">{ex.name}</div>
                <div className="text-[10px] font-mono text-slate-400">
                  {new Date(ex.createdAtMs || Date.now()).toLocaleString()}
                </div>
              </div>
              <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${statusBadgeClass(ex.status)}`}>
                {ex.status}
              </span>
            </div>
          );
        })}
      </div>

      {selected && (
        <div className="md:col-span-8 flex flex-col min-h-0">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-slate-100 truncate">{selected.name}</span>
              <span className={`text-[11px] font-mono px-1.5 py-0.5 rounded border ${statusBadgeClass(selected.status)}`}>
                {selected.status} {selected.statusText}
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => onPinBaseline(selected.body)}
                className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
              >
                <Pin className="w-3 h-3 text-indigo-400" />
                <span>{dict.pinBaseline}</span>
              </button>
              {onCreateMockFromExample && (
                <button
                  type="button"
                  onClick={() => onCreateMockFromExample(selected)}
                  className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-emerald-500/60 inline-flex items-center gap-1 cursor-pointer"
                >
                  <Server className="w-3 h-3 text-emerald-400" />
                  <span>{dict.saveAsMock}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void copyTextToClipboard(selected.body).then(() => onNotify(dict.copied));
                }}
                className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>{dict.copyBody}</span>
              </button>
              {onDeleteExample && (
                <button
                  type="button"
                  onClick={() => onDeleteExample(selected.id)}
                  aria-label={dict.deleteRequest}
                  className="p-1 rounded border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <pre className="flex-1 overflow-auto p-3 text-xs font-mono text-slate-200 whitespace-pre-wrap break-all bg-slate-950/60">
            {selected.body || dict.emptyPlaceholder}
          </pre>
        </div>
      )}
    </div>
  );
}
