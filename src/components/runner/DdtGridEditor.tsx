import { Check, Columns3, Copy, FileSpreadsheet, Pencil, Play, Plus, Trash2, Upload, X } from "lucide-react";
import { useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import type { DdtGridDataset } from "../../types/v080";
import { parseRunnerDataset } from "../../utils/runnerDataset";

export interface DdtGridEditorProps {
  dict: I18nDict;
  dataset: DdtGridDataset;
  onChange: (next: DdtGridDataset) => void;
  onDebugSingleRow?: (row: Record<string, string>, rowIndex: number) => void;
  onNotify?: (msg: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;
const INP = "px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const BTN = "h-7 px-2 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer";

const escapeCsvCell = (val: string): string =>
  /[",\r\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;

function serializeCsv(dataset: DdtGridDataset): string {
  if (dataset.columns.length === 0) return "";
  const header = dataset.columns.map(escapeCsvCell).join(",");
  const lines = dataset.rows.map((row) => dataset.columns.map((c) => escapeCsvCell(row[c] ?? "")).join(","));
  return [header, ...lines].join("\n");
}

function serializeJson(dataset: DdtGridDataset): string {
  const rows = dataset.rows.map((row) => {
    const out: Record<string, string> = {};
    for (const c of dataset.columns) out[c] = row[c] ?? "";
    return out;
  });
  return JSON.stringify(rows, null, 2);
}

export function DdtGridEditor({ dict, dataset, onChange, onDebugSingleRow, onNotify }: DdtGridEditorProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [newColName, setNewColName] = useState("");
  const [showAddCol, setShowAddCol] = useState(false);
  const [renamingCol, setRenamingCol] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedFmt, setCopiedFmt] = useState<"csv" | "json" | null>(null);

  const handleAddRow = () => {
    const cols = dataset.columns.length > 0 ? dataset.columns : ["param1"];
    const blank: Record<string, string> = {};
    for (const c of cols) blank[c] = "";
    onChange({ ...dataset, columns: cols, rows: [...dataset.rows, blank], sourceFormat: dataset.sourceFormat ?? "manual" });
  };

  const handleDeleteRow = (rowIdx: number) =>
    onChange({ ...dataset, rows: dataset.rows.filter((_, idx) => idx !== rowIdx) });

  const handleCellChange = (rowIdx: number, col: string, value: string) =>
    onChange({ ...dataset, rows: dataset.rows.map((r, idx) => (idx === rowIdx ? { ...r, [col]: value } : r)) });

  const handleAddColumn = () => {
    const candidate = newColName.trim() || `col_${dataset.columns.length + 1}`;
    if (dataset.columns.includes(candidate)) {
      onNotify?.(tr(dict, "ddtColDuplicate", `Column "${candidate}" already exists`));
      return;
    }
    onChange({
      ...dataset,
      columns: [...dataset.columns, candidate],
      rows: dataset.rows.map((row) => ({ ...row, [candidate]: "" })),
      sourceFormat: dataset.sourceFormat ?? "manual",
    });
    setNewColName("");
    setShowAddCol(false);
  };

  const commitRename = () => {
    if (!renamingCol) return;
    const oldName = renamingCol;
    const nextName = renameDraft.trim();
    setRenamingCol(null);
    if (!nextName || nextName === oldName) return;
    if (dataset.columns.includes(nextName)) {
      onNotify?.(tr(dict, "ddtColDuplicate", `Column "${nextName}" already exists`));
      return;
    }
    const nextColumns = dataset.columns.map((c) => (c === oldName ? nextName : c));
    const nextRows = dataset.rows.map((row) => {
      const updated: Record<string, string> = {};
      for (const c of nextColumns) updated[c] = c === nextName ? (row[oldName] ?? "") : (row[c] ?? "");
      return updated;
    });
    onChange({ ...dataset, columns: nextColumns, rows: nextRows });
  };

  const handleDeleteColumn = (col: string) => {
    const nextColumns = dataset.columns.filter((c) => c !== col);
    const nextRows = dataset.rows.map((row) => {
      const updated: Record<string, string> = {};
      for (const c of nextColumns) updated[c] = row[c] ?? "";
      return updated;
    });
    onChange({ ...dataset, columns: nextColumns, rows: nextRows });
  };

  const applyRawImport = (raw: string, sourceLabel: string) => {
    try {
      const parsed = parseRunnerDataset(raw, sourceLabel);
      onChange({ name: dataset.name.trim() || parsed.sourceName, columns: parsed.columns, rows: parsed.rows, sourceFormat: parsed.format });
      setImportError(null);
      setShowImport(false);
      setImportText("");
      onNotify?.(tr(dict, "ddtImportSuccess", `Imported ${parsed.rows.length} rows (${parsed.columns.length} columns)`));
    } catch (err) {
      setImportError(extractErrorMessage(err));
    }
  };

  const handleCopyExport = async (fmt: "csv" | "json") => {
    const text = fmt === "csv" ? serializeCsv(dataset) : serializeJson(dataset);
    if (!text) return;
    try {
      await copyTextToClipboard(text);
      setCopiedFmt(fmt);
      setTimeout(() => setCopiedFmt((prev) => (prev === fmt ? null : prev)), 1400);
      onNotify?.(fmt === "csv" ? tr(dict, "ddtCopiedCsv", "Dataset copied as CSV") : tr(dict, "ddtCopiedJson", "Dataset copied as JSON"));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleInitSample = () =>
    onChange({
      name: dataset.name.trim() || "test-dataset",
      columns: ["userId", "role", "expectedStatus"],
      rows: [
        { userId: "1001", role: "admin", expectedStatus: "200" },
        { userId: "1002", role: "viewer", expectedStatus: "200" },
      ],
      sourceFormat: "manual",
    });

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 flex flex-col min-w-0 text-xs overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
          <span className="font-semibold text-slate-100">{tr(dict, "ddtGridTitle", "Data-Driven Grid")}</span>
          <input value={dataset.name} onChange={(e) => onChange({ ...dataset, name: e.target.value })} placeholder={tr(dict, "ddtDatasetNamePh", "Dataset name")} aria-label={tr(dict, "ddtDatasetNamePh", "Dataset name")} className={`${INP} w-36`} />
          <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">{dataset.rows.length} × {dataset.columns.length}</span>
          {dataset.sourceFormat && (
            <span className="px-1.5 py-0.5 rounded border border-indigo-500/30 bg-indigo-950/70 text-indigo-300 font-mono text-[10px] uppercase">{dataset.sourceFormat}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button type="button" onClick={handleAddRow} className="h-7 px-2.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-medium inline-flex items-center gap-1 cursor-pointer">
            <Plus className="w-3.5 h-3.5" /><span>{tr(dict, "ddtAddRow", "Add Row")}</span>
          </button>
          <button type="button" onClick={() => setShowAddCol((v) => !v)} className={BTN}>
            <Columns3 className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "ddtAddCol", "Add Column")}</span>
          </button>
          <button type="button" onClick={() => setShowImport((v) => !v)} className={`h-7 px-2.5 rounded-md border inline-flex items-center gap-1 cursor-pointer ${showImport ? "border-indigo-500 bg-indigo-950 text-indigo-200" : "border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60"}`}>
            <Upload className="w-3.5 h-3.5 text-emerald-400" /><span>{tr(dict, "ddtImportBtn", "Import CSV/JSON")}</span>
          </button>
          <button type="button" disabled={dataset.columns.length === 0} onClick={() => void handleCopyExport("csv")} className={BTN}>
            {copiedFmt === "csv" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{tr(dict, "ddtExportCsv", "Copy CSV")}</span>
          </button>
          <button type="button" disabled={dataset.columns.length === 0} onClick={() => void handleCopyExport("json")} className={BTN}>
            {copiedFmt === "json" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{tr(dict, "ddtExportJson", "Copy JSON")}</span>
          </button>
        </div>
      </div>

      {showAddCol && (
        <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/70 flex items-center gap-2 flex-wrap">
          <input
            value={newColName}
            onChange={(e) => setNewColName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); handleAddColumn(); }
              if (e.key === "Escape") setShowAddCol(false);
            }}
            placeholder={tr(dict, "ddtNewColPh", "Column variable name (e.g. userId)")}
            aria-label={tr(dict, "ddtNewColPh", "Column variable name")}
            autoFocus
            className={`${INP} w-56`}
          />
          <button type="button" onClick={handleAddColumn} className="px-2.5 py-1 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium cursor-pointer">
            {tr(dict, "add", "Add")}
          </button>
          <button type="button" onClick={() => setShowAddCol(false)} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {showImport && (
        <div className="p-3 border-b border-slate-800 bg-slate-950/80 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] text-slate-300">{tr(dict, "ddtImportHint", "Paste RFC 4180 CSV or a JSON array of objects, or load from a local file:")}</span>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.json,.txt"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void file.text().then((text) => applyRawImport(text, file.name));
                e.target.value = "";
              }}
            />
            <button type="button" onClick={() => fileRef.current?.click()} className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              <Upload className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "ddtLoadFile", "Load File")}</span>
            </button>
          </div>
          <textarea rows={4} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={"userId,role\n1001,admin\n1002,viewer"} className="w-full p-2 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
          {importError && <div className="text-[11px] font-mono text-rose-400">{importError}</div>}
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => { setShowImport(false); setImportError(null); }} className="px-2.5 py-1 rounded border border-slate-700 text-slate-300 hover:text-slate-100 cursor-pointer">
              {tr(dict, "cancel", "Cancel")}
            </button>
            <button type="button" disabled={!importText.trim()} onClick={() => applyRawImport(importText, importText.trim().startsWith("[") ? "pasted.json" : "pasted.csv")} className="px-3 py-1 rounded bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">
              {tr(dict, "ddtApplyImport", "Apply Import")}
            </button>
          </div>
        </div>
      )}

      {dataset.columns.length === 0 ? (
        <div className="p-6 text-center space-y-2 text-slate-400">
          <div>{tr(dict, "ddtEmptyMsg", "No columns defined yet. Add columns, load a CSV/JSON file, or start with a sample table.")}</div>
          <button type="button" onClick={handleInitSample} className="px-3 py-1.5 rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white font-medium cursor-pointer">
            {tr(dict, "ddtInitSample", "Create Sample Table")}
          </button>
        </div>
      ) : (
        <div className="overflow-auto max-h-80">
          <table className="w-full border-collapse font-mono text-xs">
            <thead className="sticky top-0 z-10 bg-slate-900 border-b border-slate-800">
              <tr>
                <th className="w-10 px-2 py-1.5 text-center text-[10px] font-sans text-slate-500 border-r border-slate-800">#</th>
                {dataset.columns.map((col) => (
                  <th key={col} className="px-2 py-1.5 text-start font-medium text-indigo-300 border-r border-slate-800 min-w-[130px]">
                    {renamingCol === col ? (
                      <input
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") { e.preventDefault(); commitRename(); }
                          if (e.key === "Escape") setRenamingCol(null);
                        }}
                        autoFocus
                        className="w-full px-1.5 py-0.5 text-xs font-mono rounded border border-indigo-500 bg-slate-950 text-slate-100 outline-none"
                      />
                    ) : (
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate" title={`{{${col}}}`}>{col}</span>
                        <span className="inline-flex items-center gap-0.5 shrink-0">
                          <button type="button" onClick={() => { setRenamingCol(col); setRenameDraft(col); }} title={tr(dict, "ddtRenameCol", "Rename column")} aria-label={tr(dict, "ddtRenameCol", "Rename column")} className="p-0.5 text-slate-500 hover:text-indigo-300 cursor-pointer">
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button type="button" onClick={() => handleDeleteColumn(col)} title={tr(dict, "ddtDeleteCol", "Delete column")} aria-label={tr(dict, "ddtDeleteCol", "Delete column")} className="p-0.5 text-slate-500 hover:text-rose-400 cursor-pointer">
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      </div>
                    )}
                  </th>
                ))}
                <th className="w-28 px-2 py-1.5 text-end text-[10px] font-sans text-slate-400">{tr(dict, "ddtActionsCol", "Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {dataset.rows.length === 0 ? (
                <tr>
                  <td colSpan={dataset.columns.length + 2} className="py-5 text-center font-sans text-slate-500">
                    {tr(dict, "ddtNoRows", "No data rows yet. Click Add Row to insert test iterations.")}
                  </td>
                </tr>
              ) : (
                dataset.rows.map((row, rowIdx) => (
                  <tr key={rowIdx} className="border-b border-slate-800/70 hover:bg-slate-900/50">
                    <td className="px-2 py-1 text-center text-[11px] text-slate-500 border-r border-slate-800/70">{rowIdx + 1}</td>
                    {dataset.columns.map((col) => (
                      <td key={col} className="p-0.5 border-r border-slate-800/70">
                        <input
                          value={row[col] ?? ""}
                          onChange={(e) => handleCellChange(rowIdx, col, e.target.value)}
                          placeholder="—"
                          aria-label={`${col} row ${rowIdx + 1}`}
                          className="w-full px-2 py-1 text-xs font-mono bg-transparent text-slate-100 rounded border border-transparent hover:border-slate-800 focus:border-indigo-500 focus:bg-slate-950 outline-none"
                        />
                      </td>
                    ))}
                    <td className="px-2 py-1 text-end whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button type="button" disabled={!onDebugSingleRow} onClick={() => onDebugSingleRow?.(row, rowIdx)} title={tr(dict, "ddtDebugRowTitle", "Run single row iteration")} className="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/35 text-emerald-300 hover:bg-emerald-500 hover:text-white disabled:opacity-40 font-sans text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer">
                          <Play className="w-3 h-3" /><span>{tr(dict, "ddtDebugRow", "Debug Row")}</span>
                        </button>
                        <button type="button" onClick={() => handleDeleteRow(rowIdx)} aria-label={tr(dict, "ddtDeleteRow", "Delete row")} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
