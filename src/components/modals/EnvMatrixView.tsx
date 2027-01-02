import { AlertTriangle, Eye, EyeOff, Filter, Globe2, KeyRound, Lock, Plus, RotateCcw, Save, Search, Trash2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { EnvironmentsFile } from "../../types/api";
import type { EnvMatrixCell, EnvMatrixRow } from "../../types/v090";
import { applyEnvMatrixToEnvs, buildEnvMatrix, createEmptyEnvMatrixRow, recomputeEnvMatrixRowFlags } from "../../utils/envMatrixModel";

export interface EnvMatrixViewProps {
  dict: I18nDict;
  environments: EnvironmentsFile;
  onSaveEnvironments: (next: EnvironmentsFile) => void;
  onNotify?: (msg: string) => void;
}

interface MatrixEntry {
  uid: string;
  row: EnvMatrixRow;
  isDraft?: boolean;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const FOCUS = "focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1";

export function EnvMatrixView({ dict, environments, onSaveEnvironments, onNotify }: EnvMatrixViewProps) {
  const captionId = useId();
  const searchId = useId();
  const seqRef = useRef(0);
  const nextUid = () => `mx-${++seqRef.current}`;
  const toEntries = (envs: EnvironmentsFile): MatrixEntry[] => buildEnvMatrix(envs).map((row) => ({ uid: nextUid(), row }));

  const [entries, setEntries] = useState<MatrixEntry[]>(() => toEntries(environments));
  const [search, setSearch] = useState("");
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [revealSecrets, setRevealSecrets] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setEntries(toEntries(environments));
    setDirty(false);
  }, [environments]);

  const profileIds = useMemo(() => environments.profiles.map((p) => p.id), [environments.profiles]);

  const duplicateKeys = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { row } of entries) {
      const k = row.key.trim();
      if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return new Set(Array.from(counts.entries()).filter(([, n]) => n > 1).map(([k]) => k));
  }, [entries]);

  const stats = useMemo(() => {
    let missing = 0;
    let diff = 0;
    let issues = 0;
    for (const { row } of entries) {
      if (row.hasMissing) missing += 1;
      if (row.hasDiff) diff += 1;
      if (row.hasMissing || row.hasDiff) issues += 1;
    }
    return { total: entries.length, missing, diff, issues };
  }, [entries]);

  const visibleEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter(({ row, isDraft }) => {
      if (isDraft && !row.key.trim()) return true;
      if (issuesOnly && !row.hasMissing && !row.hasDiff) return false;
      if (!q) return true;
      if (row.key.toLowerCase().includes(q)) return true;
      if (row.secret) return false;
      if (row.globalCell.value.toLowerCase().includes(q)) return true;
      return profileIds.some((id) => (row.cells[id]?.value ?? "").toLowerCase().includes(q));
    });
  }, [entries, issuesOnly, profileIds, search]);

  const mutateRow = (uid: string, updater: (row: EnvMatrixRow) => EnvMatrixRow) => {
    setEntries((prev) =>
      prev.map((e) => (e.uid === uid ? { ...e, row: recomputeEnvMatrixRowFlags(updater(e.row), profileIds) } : e))
    );
    setDirty(true);
  };

  const updateEnvCellValue = (uid: string, envId: string, value: string) =>
    mutateRow(uid, (row) => {
      const prev: EnvMatrixCell = row.cells[envId] ?? { envId, value: "", enabled: true, present: false };
      return { ...row, cells: { ...row.cells, [envId]: { ...prev, value, present: value !== "" } } };
    });

  const handleAddRow = () => {
    setEntries((prev) => [...prev, { uid: nextUid(), row: createEmptyEnvMatrixRow("", environments, false), isDraft: true }]);
    setDirty(true);
  };

  const handleDeleteRow = (uid: string) => {
    setEntries((prev) => prev.filter((e) => e.uid !== uid));
    setDirty(true);
  };

  const handleSave = () => {
    onSaveEnvironments(applyEnvMatrixToEnvs(environments, entries.map((e) => e.row)));
    setDirty(false);
    onNotify?.(tr(dict, "envMatrixSaved", "Saved environment matrix"));
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-950/90 text-slate-100 flex flex-col min-h-0 overflow-hidden">
      <div className="px-3.5 py-2.5 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <KeyRound className="w-4 h-4 text-indigo-400 shrink-0" aria-hidden="true" />
          <h3 className="text-xs font-semibold text-slate-100">{tr(dict, "envMatrixTitle", "Multi-Environment Variable Matrix")}</h3>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
            {stats.total} {tr(dict, "envMatrixVars", "vars")} · {environments.profiles.length} {tr(dict, "envMatrixEnvs", "envs")}
          </span>
          {stats.missing > 0 && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-950/80 text-amber-300 border border-amber-500/40">
              {stats.missing} {tr(dict, "envMatrixMissing", "missing")}
            </span>
          )}
          {stats.diff > 0 && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-950/80 text-sky-300 border border-sky-500/40">
              {stats.diff} {tr(dict, "envMatrixDiff", "diff")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="flex items-center gap-1 px-2 h-7 rounded-md border border-slate-700 bg-slate-950">
            <Search className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <label htmlFor={searchId} className="sr-only">{tr(dict, "envMatrixSearchPh", "Filter variables")}</label>
            <input
              id={searchId}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr(dict, "envMatrixSearchPh", "Filter key or value...")}
              className="bg-transparent text-xs text-slate-100 outline-none w-36"
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} aria-label={tr(dict, "clear", "Clear")} className={`text-slate-500 hover:text-slate-200 cursor-pointer ${FOCUS}`}>
                <X className="w-3 h-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="button"
            aria-pressed={issuesOnly}
            onClick={() => setIssuesOnly((v) => !v)}
            className={`h-7 px-2.5 text-xs rounded-md border inline-flex items-center gap-1.5 cursor-pointer ${FOCUS} ${
              issuesOnly ? "border-amber-500/60 bg-amber-950/70 text-amber-200 font-medium" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"
            }`}
          >
            <Filter className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{tr(dict, "envMatrixIssuesOnly", "Missing / Diff Only")}</span>
            <span className="text-[10px] font-mono px-1 rounded bg-slate-900/80">{stats.issues}</span>
          </button>

          <button
            type="button"
            aria-pressed={revealSecrets}
            onClick={() => setRevealSecrets((v) => !v)}
            className={`h-7 px-2.5 text-xs rounded-md border inline-flex items-center gap-1.5 cursor-pointer ${FOCUS} ${
              revealSecrets ? "border-indigo-500/60 bg-indigo-950/70 text-indigo-200" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"
            }`}
          >
            {revealSecrets ? <EyeOff className="w-3.5 h-3.5" aria-hidden="true" /> : <Eye className="w-3.5 h-3.5" aria-hidden="true" />}
            <span>{revealSecrets ? tr(dict, "envMatrixMaskSecrets", "Mask Secrets") : tr(dict, "envMatrixRevealSecrets", "Reveal Secrets")}</span>
          </button>

          <button type="button" onClick={handleAddRow} className={`h-7 px-2.5 text-xs rounded-md border border-dashed border-indigo-500/50 bg-indigo-950/30 text-indigo-300 hover:bg-indigo-950/70 inline-flex items-center gap-1 cursor-pointer ${FOCUS}`}>
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{tr(dict, "envMatrixAddRow", "+ Add Variable Row")}</span>
          </button>

          {dirty && (
            <button type="button" onClick={() => { setEntries(toEntries(environments)); setDirty(false); }} aria-label={tr(dict, "reset", "Reset changes")} className={`h-7 px-2 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 inline-flex items-center gap-1 cursor-pointer ${FOCUS}`}>
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{tr(dict, "reset", "Reset")}</span>
            </button>
          )}

          <button type="button" onClick={handleSave} className={`h-7 px-3 text-xs font-semibold rounded-md bg-indigo-500 hover:bg-indigo-600 text-white inline-flex items-center gap-1.5 cursor-pointer ${FOCUS}`}>
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{tr(dict, "envMatrixSave", "Save Matrix")}</span>
          </button>
        </div>
      </div>

      {duplicateKeys.size > 0 && (
        <div role="alert" className="px-3.5 py-1.5 text-[11px] bg-amber-950/50 border-b border-amber-500/30 text-amber-200 flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
          <span>{tr(dict, "envMatrixDupWarn", "Duplicate variable keys detected (last row wins on save):")} <strong className="font-mono">{Array.from(duplicateKeys).join(", ")}</strong></span>
        </div>
      )}

      <div tabIndex={0} role="region" aria-labelledby={captionId} className={`flex-1 overflow-auto max-h-[58vh] ${FOCUS}`}>
        <table className="w-full border-separate border-spacing-0 text-xs">
          <caption id={captionId} className="sr-only">{tr(dict, "envMatrixTitle", "Multi-Environment Variable Matrix")}</caption>
          <thead className="sticky top-0 z-20 bg-slate-900 text-slate-300">
            <tr>
              <th scope="col" className="sticky left-0 z-30 bg-slate-900 px-3 py-2 text-left font-semibold border-b border-r border-slate-800 min-w-[190px]">{tr(dict, "key", "Key")}</th>
              <th scope="col" className="px-2 py-2 text-center font-semibold border-b border-r border-slate-800 w-16">
                <span className="inline-flex items-center gap-1"><Lock className="w-3 h-3 text-amber-400" aria-hidden="true" />{tr(dict, "envSecret", "Secret")}</span>
              </th>
              <th scope="col" className="px-2.5 py-2 text-left font-semibold border-b border-r border-slate-800 min-w-[165px]">
                <span className="inline-flex items-center gap-1 text-emerald-300"><Globe2 className="w-3.5 h-3.5" aria-hidden="true" />{tr(dict, "envGlobalsTab", "Globals")}</span>
              </th>
              {environments.profiles.map((prof) => (
                <th key={prof.id} scope="col" className="px-2.5 py-2 text-left font-semibold border-b border-r border-slate-800 min-w-[175px]">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-slate-100">{prof.name}</span>
                    {prof.id === environments.activeId && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 shrink-0">{tr(dict, "oauth2SlotActive", "Active")}</span>
                    )}
                  </div>
                </th>
              ))}
              <th scope="col" className="px-2 py-2 text-center font-semibold border-b border-slate-800 w-12">
                <span className="sr-only">{tr(dict, "removeRow", "Delete row")}</span>
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-800/80">
            {visibleEntries.length === 0 ? (
              <tr>
                <td colSpan={environments.profiles.length + 4} className="px-4 py-8 text-center text-xs text-slate-500">
                  {entries.length === 0 ? tr(dict, "envMatrixEmpty", "No variables yet. Click \"+ Add Variable Row\" to define keys across environments.") : tr(dict, "envMatrixNoMatches", "No variables match the current filter.")}
                </td>
              </tr>
            ) : (
              visibleEntries.map(({ uid, row }) => {
                const isDup = duplicateKeys.has(row.key.trim());
                const globalProvides = row.globalCell.present && row.globalCell.enabled && row.globalCell.value !== "";
                const inputType = row.secret && !revealSecrets ? "password" : "text";
                return (
                  <tr key={uid} className="hover:bg-slate-900/50">
                    <th scope="row" className="sticky left-0 z-10 bg-slate-950 px-2.5 py-1.5 border-b border-r border-slate-800 font-normal align-middle">
                      <div className="flex items-center gap-1.5">
                        <input
                          value={row.key}
                          onChange={(e) => mutateRow(uid, (r) => ({ ...r, key: e.target.value }))}
                          placeholder="API_BASE_URL"
                          aria-label={`Variable key ${row.key || "new row"}`}
                          className={`w-full px-2 py-1 text-xs font-mono rounded border bg-slate-900 text-slate-100 outline-none focus:border-indigo-500 ${isDup ? "border-amber-500/70" : "border-slate-700"}`}
                        />
                        {row.hasMissing && <span title={tr(dict, "envMatrixMissingHint", "Missing in one or more environments")} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />}
                        {row.hasDiff && <span title={tr(dict, "envMatrixDiffHint", "Differs across environments")} className="w-2 h-2 rounded-full bg-sky-400 shrink-0" />}
                      </div>
                    </th>

                    <td className="px-2 py-1.5 text-center border-b border-r border-slate-800 align-middle">
                      <input type="checkbox" checked={row.secret} onChange={(e) => mutateRow(uid, (r) => ({ ...r, secret: e.target.checked }))} aria-label={`Mark ${row.key || "variable"} as secret`} className="accent-amber-500 cursor-pointer" />
                    </td>

                    <td className="px-2 py-1.5 border-b border-r border-slate-800 align-middle">
                      <input
                        type={inputType}
                        value={row.globalCell.value}
                        onChange={(e) => mutateRow(uid, (r) => ({ ...r, globalCell: { ...r.globalCell, value: e.target.value, present: e.target.value !== "" } }))}
                        placeholder="—"
                        aria-label={`Global value for ${row.key || "variable"}`}
                        className="w-full px-2 py-1 text-xs font-mono rounded border border-slate-800 bg-slate-900/70 text-emerald-200 placeholder:text-slate-600 outline-none focus:border-emerald-500/70"
                      />
                    </td>

                    {environments.profiles.map((prof) => {
                      const cell = row.cells[prof.id] ?? { envId: prof.id, value: "", enabled: true, present: false };
                      const isMissingCell = (!cell.present && !globalProvides) || (cell.present && cell.value === "" && row.hasMissing);
                      const inherited = !cell.present && globalProvides;
                      const cellCls = isMissingCell
                        ? "border-amber-500/40 bg-amber-950/20 text-slate-100 placeholder:text-amber-500/70"
                        : inherited
                          ? "border-slate-800 bg-slate-900/40 text-slate-200 placeholder:text-emerald-500/60"
                          : "border-slate-700 bg-slate-900 text-slate-100 placeholder:text-slate-600";
                      return (
                        <td key={prof.id} className="px-2 py-1.5 border-b border-r border-slate-800 align-middle">
                          <input
                            type={inputType}
                            value={cell.value}
                            onChange={(e) => updateEnvCellValue(uid, prof.id, e.target.value)}
                            placeholder={inherited ? tr(dict, "envMatrixInheritedPh", "← Global") : tr(dict, "envMatrixMissingPh", "missing")}
                            aria-label={`${prof.name} value for ${row.key || "variable"}`}
                            className={`w-full px-2 py-1 text-xs font-mono rounded border outline-none focus:border-indigo-500 ${cellCls}`}
                          />
                        </td>
                      );
                    })}

                    <td className="px-1.5 py-1.5 text-center border-b border-slate-800 align-middle">
                      <button type="button" onClick={() => handleDeleteRow(uid)} aria-label={`Delete variable ${row.key || "row"}`} className={`p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 cursor-pointer ${FOCUS}`}>
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
