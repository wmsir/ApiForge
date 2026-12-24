import { Database, FileSpreadsheet, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { parseRunnerDataset, type RunnerDataset } from "../../utils/runnerDataset";

interface RunnerDatasetBarProps {
  dict: I18nDict;
  iterations: number;
  onIterationsChange: (n: number) => void;
  dataset: RunnerDataset | null;
  onDatasetChange: (next: RunnerDataset | null) => void;
  disabled: boolean;
}

export function RunnerDatasetBar({
  dict,
  iterations,
  onIterationsChange,
  dataset,
  onDatasetChange,
  disabled,
}: RunnerDatasetBarProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [rawText, setRawText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const loadRaw = (content: string, sourceName: string) => {
    try {
      const parsed = parseRunnerDataset(content, sourceName);
      onDatasetChange(parsed);
      onIterationsChange(Math.min(50, Math.max(1, parsed.rows.length)));
      setError(null);
      setShowPaste(false);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    loadRaw(text, file.name);
  };

  return (
    <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/50 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
        <div className="flex items-center gap-2 flex-wrap">
          <Database className="w-3.5 h-3.5 text-indigo-400" />
          <label className="flex items-center gap-1.5 text-slate-300">
            <span className="text-slate-400">{dict.runnerIterations}</span>
            <input
              type="number"
              min={1}
              max={50}
              disabled={disabled}
              value={iterations}
              onChange={(e) =>
                onIterationsChange(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
              }
              className="w-16 h-7 px-2 font-mono text-xs rounded border border-slate-700 bg-slate-950 text-slate-100 disabled:opacity-50"
            />
          </label>

          <input
            ref={fileRef}
            type="file"
            accept=".csv,.json,.txt"
            className="hidden"
            onChange={(e) => {
              void handleFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={disabled}
            onClick={() => fileRef.current?.click()}
            className="h-7 px-2.5 rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <Upload className="w-3 h-3 text-indigo-400" />
            <span>{dict.runnerLoadDataFile}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setShowPaste((v) => !v)}
            className="h-7 px-2.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
          >
            <FileSpreadsheet className="w-3 h-3 text-emerald-400" />
            <span>{dict.runnerPasteDataset}</span>
          </button>
        </div>

        {dataset && (
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/30 text-emerald-300 font-mono text-[11px]">
              {dataset.sourceName} · {dataset.rows.length} {dict.runnerDatasetRows} ·{" "}
              {dataset.columns.slice(0, 4).join(", ")}
              {dataset.columns.length > 4 ? "…" : ""}
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onDatasetChange(null);
                onIterationsChange(1);
              }}
              aria-label={dict.runnerClearDataset}
              title={dict.runnerClearDataset}
              className="p-1 rounded border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {showPaste && (
        <div className="space-y-1.5">
          <textarea
            rows={4}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={'userId,role\n101,admin\n102,viewer'}
            className="w-full p-2 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500">{dict.runnerDatasetHint}</span>
            <button
              type="button"
              onClick={() => loadRaw(rawText, "pasted." + (rawText.trim().startsWith("[") ? "json" : "csv"))}
              className="px-2.5 py-1 text-xs rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium cursor-pointer"
            >
              {dict.apply}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="text-[11px] font-mono text-rose-400">{error}</div>
      )}
    </div>
  );
}
