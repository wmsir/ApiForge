import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { computeLineDiff } from "../../utils/textDiff";

export function DevToolsRegexDiffTab({ dict }: { dict: I18nDict }) {
  const [pattern, setPattern] = useState("(\\w+)@([\\w.-]+\\.\\w+)");
  const [flags, setFlags] = useState("gi");
  const [sample, setSample] = useState("Contact: alice@example.com or ops@fwpt.cn");
  const [diffA, setDiffA] = useState('{\n  "version": "0.2.5",\n  "mitm": false\n}');
  const [diffB, setDiffB] = useState('{\n  "version": "0.2.6",\n  "mitm": true\n}');

  const regexResult = useMemo(() => {
    if (!pattern) return { matches: [] as Array<{ full: string; groups: string[]; index: number }>, error: null };
    try {
      const safeFlags = flags.includes("g") ? flags : `${flags}g`;
      const re = new RegExp(pattern, safeFlags);
      const matches: Array<{ full: string; groups: string[]; index: number }> = [];
      let m = re.exec(sample);
      let guard = 0;
      while (m !== null && guard < 100) {
        matches.push({ full: m[0] ?? "", groups: m.slice(1).map((g) => g ?? ""), index: m.index });
        if (m[0] === "") re.lastIndex++;
        m = re.exec(sample);
        guard++;
      }
      return { matches, error: null };
    } catch (err) {
      return { matches: [], error: err instanceof Error ? err.message : String(err) };
    }
  }, [pattern, flags, sample]);

  const diff = useMemo(() => computeLineDiff(diffA, diffB), [diffA, diffB]);

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-2">
        <div className="font-semibold text-slate-200">{dict.toolboxRegexTitle}</div>
        <div className="flex items-center gap-2">
          <input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="Regular expression"
            className="flex-1 px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-indigo-300 outline-none focus:border-indigo-500"
          />
          <input
            value={flags}
            onChange={(e) => setFlags(e.target.value)}
            placeholder="gi"
            className="w-16 px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-200"
          />
        </div>
        <textarea
          rows={3}
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          className="w-full p-2 font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
        {regexResult.error ? (
          <div className="p-2 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px]">
            {regexResult.error}
          </div>
        ) : (
          <div className="p-2 rounded border border-slate-800 bg-slate-950 space-y-1 max-h-32 overflow-auto font-mono text-[11px]">
            {regexResult.matches.length === 0 ? (
              <span className="text-slate-500">{dict.emptyValue}</span>
            ) : (
              regexResult.matches.map((m, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="text-slate-500">#{i + 1} @{m.index}</span>
                  <span className="text-emerald-300">{m.full}</span>
                  {m.groups.length > 0 && (
                    <span className="text-indigo-300">[{m.groups.join(" | ")}]</span>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div className="pt-3 border-t border-slate-800 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-200">{dict.toolboxDiffTitle}</span>
          <span className="font-mono text-[11px]">
            <span className="text-emerald-400">+{diff.added}</span>{" "}
            <span className="text-rose-400">-{diff.removed}</span>
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <textarea rows={4} value={diffA} onChange={(e) => setDiffA(e.target.value)} className="p-2 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
          <textarea rows={4} value={diffB} onChange={(e) => setDiffB(e.target.value)} className="p-2 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
        </div>
        <div className="rounded border border-slate-800 bg-slate-950 max-h-40 overflow-auto font-mono text-[11px]">
          {diff.lines.map((line, i) => (
            <div
              key={i}
              className={`px-2 py-0.5 flex gap-2 whitespace-pre-wrap break-all ${
                line.type === "added"
                  ? "bg-emerald-950/60 text-emerald-300"
                  : line.type === "removed"
                    ? "bg-rose-950/60 text-rose-300"
                    : "text-slate-400"
              }`}
            >
              <span className="w-3 shrink-0">{line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}</span>
              <span>{line.text}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
