import {
  Check, Copy, FolderGit2, Globe, Loader2, Play, Plus, Server, ShieldCheck, Square, Trash2, Wand2, Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import {
  exportGitTextWorkspace, generateMocksFromSchema, getInteractiveDocsStatus,
  importGitTextWorkspace, startInteractiveDocs, stopInteractiveDocs,
} from "../../services/v070Bridge";
import type { CollectionFile } from "../../types/api";
import type {
  FaultInjectionProfile, GitTextImportResult, InteractiveDocsStatus,
  MockFromSchemaResponse, SchemaFieldNode, SchemaFieldType,
} from "../../types/v070";
import {
  fieldTreeToAssertions, fieldTreeToJsonSchema, fieldTreeToSampleJson,
  type GeneratedAssertionRule,
} from "../../utils/schemaSyncEngine";

export interface SchemaDesignerTabProps {
  dict: I18nDict;
  activeCol?: CollectionFile | null;
  envsJson?: string;
  initialFields?: SchemaFieldNode[];
  onSyncRequestBody?: (bodyJson: string) => void;
  onApplyAssertions?: (rules: GeneratedAssertionRule[]) => void;
  onApplyMockRules?: (mockResp: MockFromSchemaResponse) => void;
  onImportGitWorkspace?: (result: GitTextImportResult) => void;
  onNotify?: (msg: string) => void;
}

const INP = "w-full px-2 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const FIELD_TYPES: SchemaFieldType[] = ["string", "integer", "number", "boolean", "object", "array", "ref"];

const DEFAULT_FIELDS: SchemaFieldNode[] = [
  { id: "f-1", name: "id", type: "string", required: true, example: "ord_1001", description: "Unique identifier" },
  { id: "f-2", name: "email", type: "string", required: true, example: "user@example.com", description: "Contact email" },
  { id: "f-3", name: "amount", type: "number", required: true, example: "49.9", description: "Total amount" },
];

export function SchemaDesignerTab({
  dict, activeCol, envsJson = "[]", initialFields,
  onSyncRequestBody, onApplyAssertions, onApplyMockRules, onImportGitWorkspace, onNotify,
}: SchemaDesignerTabProps) {
  const [fields, setFields] = useState<SchemaFieldNode[]>(initialFields?.length ? initialFields : DEFAULT_FIELDS);
  const [basePath, setBasePath] = useState("/api/v1/orders");
  const [fault, setFault] = useState<FaultInjectionProfile>({
    latencyMinMs: 0, latencyMaxMs: 120, errorRatePct: 0, errorStatus: 503, dropConnection: false,
  });
  const [showFault, setShowFault] = useState(false);

  const [docsPort, setDocsPort] = useState(4780);
  const [docsTitle, setDocsTitle] = useState(activeCol?.name || "API Reference");
  const [allowTryIt, setAllowTryIt] = useState(true);
  const [bindLan, setBindLan] = useState(true);
  const [docsStatus, setDocsStatus] = useState<InteractiveDocsStatus | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [workspaceDir, setWorkspaceDir] = useState("./apiforge-workspace");
  const [gitSummary, setGitSummary] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    void getInteractiveDocsStatus().then(setDocsStatus).catch(() => {});
  }, []);

  const notify = (msg: string) => {
    setNotice(msg);
    setErrMsg(null);
    onNotify?.(msg);
  };

  const updateField = (id: string, patch: Partial<SchemaFieldNode>) => {
    setFields((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const addField = () => {
    setFields((prev) => [
      ...prev,
      { id: `f-${Date.now()}-${prev.length}`, name: `field_${prev.length + 1}`, type: "string", required: false, example: "", description: "" },
    ]);
  };

  const handleSyncBody = () => {
    const json = JSON.stringify(fieldTreeToSampleJson(fields), null, 2);
    onSyncRequestBody?.(json);
    notify(tr(dict, "schemaSyncedBody", "Synced generated JSON sample to Request Body."));
  };

  const handleGenAssertions = () => {
    const rules = fieldTreeToAssertions(fields);
    onApplyAssertions?.(rules);
    notify(`${tr(dict, "schemaGenAssertionsOk", "Generated assertions")}: ${rules.length}`);
  };

  const handleGenMocks = async () => {
    if (busy) return;
    setBusy("mock"); setErrMsg(null);
    try {
      const schemaJson = JSON.stringify(fieldTreeToJsonSchema(fields));
      const res = await generateMocksFromSchema({
        schemaJson,
        basePath: basePath.trim() || "/api/mock",
        faultProfile: showFault ? fault : null,
      });
      if (!res.ok) { setErrMsg(res.error || "Mock generation failed"); return; }
      onApplyMockRules?.(res);
      notify(res.summary);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleToggleDocs = async () => {
    if (busy) return;
    setBusy("docs"); setErrMsg(null);
    try {
      if (docsStatus?.running) {
        const next = await stopInteractiveDocs();
        setDocsStatus(next);
        notify(tr(dict, "docsServerStopped", "Interactive docs server stopped."));
      } else {
        const next = await startInteractiveDocs({
          port: docsPort,
          title: docsTitle.trim() || "API Reference",
          collectionJson: JSON.stringify(activeCol ?? { name: docsTitle, requests: [] }),
          allowTryIt,
          bindLan,
        });
        setDocsStatus(next);
        notify(`${tr(dict, "docsServerStarted", "Interactive docs running at")} ${next.lanUrl || next.url}`);
      }
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleGitExport = async () => {
    if (busy || !workspaceDir.trim()) return;
    setBusy("git-exp"); setErrMsg(null);
    try {
      const res = await exportGitTextWorkspace(
        workspaceDir.trim(),
        JSON.stringify(activeCol ?? { name: "Collection", requests: [] }),
        envsJson,
      );
      if (!res.ok) { setErrMsg(res.error || "Export failed"); return; }
      setGitSummary(`${res.summary} (${res.writtenFiles.length} files)`);
      notify(res.summary);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleGitImport = async () => {
    if (busy || !workspaceDir.trim()) return;
    setBusy("git-imp"); setErrMsg(null);
    try {
      const res = await importGitTextWorkspace(workspaceDir.trim());
      if (!res.ok) { setErrMsg(res.error || "Import failed"); return; }
      const conflicts = res.conflictFiles.length ? ` · ${res.conflictFiles.length} conflicts` : "";
      setGitSummary(`${res.summary}${conflicts}`);
      onImportGitWorkspace?.(res);
      notify(res.summary);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const activeDocsUrl = docsStatus?.lanUrl || docsStatus?.url || "";

  return (
    <div className="space-y-3 text-xs text-slate-100">
      {errMsg && <div className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px]">{errMsg}</div>}
      {notice && <div className="px-3 py-2 rounded-lg border border-emerald-500/40 bg-emerald-950/40 text-emerald-300 text-[11px]">{notice}</div>}

      <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/70 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="font-semibold text-slate-100">{tr(dict, "schemaDesignerTitle", "Schema-First Visual Designer")}</span>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" onClick={addField} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-indigo-500 text-slate-200 inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3 h-3" /><span>{tr(dict, "schemaAddField", "Add Field")}</span>
            </button>
            <button type="button" onClick={handleSyncBody} className="px-2.5 py-1 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium inline-flex items-center gap-1 cursor-pointer">
              <Wand2 className="w-3 h-3" /><span>{tr(dict, "schemaSyncBodyBtn", "Sync to Request Body")}</span>
            </button>
            <button type="button" onClick={handleGenAssertions} className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium inline-flex items-center gap-1 cursor-pointer">
              <ShieldCheck className="w-3 h-3" /><span>{tr(dict, "schemaGenAssertBtn", "Generate Assertions")}</span>
            </button>
            <button type="button" onClick={() => setShowFault((v) => !v)} className={`px-2 py-1 rounded border inline-flex items-center gap-1 cursor-pointer ${showFault ? "border-amber-500 bg-amber-950 text-amber-300" : "border-slate-700 bg-slate-900 text-slate-300"}`}>
              <Zap className="w-3 h-3" /><span>{tr(dict, "schemaFaultBtn", "Fault Injection")}</span>
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void handleGenMocks()} className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-medium inline-flex items-center gap-1 cursor-pointer">
              {busy === "mock" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Server className="w-3 h-3" />}
              <span>{tr(dict, "schemaGenMockBtn", "Generate Mock Rules")}</span>
            </button>
          </div>
        </div>

        {showFault && (
          <div className="p-2.5 rounded-lg border border-amber-500/30 bg-amber-950/20 grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
            <label className="space-y-1"><span className="text-[10px] text-slate-400">Base Path</span><input value={basePath} onChange={(e) => setBasePath(e.target.value)} className={`${INP} font-mono`} /></label>
            <label className="space-y-1"><span className="text-[10px] text-slate-400">Min ms</span><input type="number" min={0} value={fault.latencyMinMs} onChange={(e) => setFault({ ...fault, latencyMinMs: Number(e.target.value) || 0 })} className={`${INP} font-mono`} /></label>
            <label className="space-y-1"><span className="text-[10px] text-slate-400">Max ms</span><input type="number" min={0} value={fault.latencyMaxMs} onChange={(e) => setFault({ ...fault, latencyMaxMs: Number(e.target.value) || 0 })} className={`${INP} font-mono`} /></label>
            <label className="space-y-1"><span className="text-[10px] text-slate-400">Error %</span><input type="number" min={0} max={100} value={fault.errorRatePct} onChange={(e) => setFault({ ...fault, errorRatePct: Number(e.target.value) || 0 })} className={`${INP} font-mono`} /></label>
            <label className="space-y-1"><span className="text-[10px] text-slate-400">Error Status</span><input type="number" value={fault.errorStatus} onChange={(e) => setFault({ ...fault, errorStatus: Number(e.target.value) || 500 })} className={`${INP} font-mono`} /></label>
            <label className="inline-flex items-center gap-1.5 pb-1.5 cursor-pointer"><input type="checkbox" checked={fault.dropConnection} onChange={(e) => setFault({ ...fault, dropConnection: e.target.checked })} className="accent-amber-500" /><span className="text-[11px] text-amber-200">Drop Conn</span></label>
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-left border-collapse">
            <thead className="bg-slate-900/80 text-[10px] uppercase text-slate-400">
              <tr>
                <th className="px-2 py-1.5">Field</th>
                <th className="px-2 py-1.5 w-24">Type</th>
                <th className="px-2 py-1.5 w-12 text-center">Req</th>
                <th className="px-2 py-1.5">Example / Mock</th>
                <th className="px-2 py-1.5">Description / $ref</th>
                <th className="px-2 py-1.5 w-8" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {fields.map((f) => (
                <tr key={f.id} className="bg-slate-950/40">
                  <td className="p-1.5"><input value={f.name} onChange={(e) => updateField(f.id, { name: e.target.value })} className={`${INP} font-mono`} /></td>
                  <td className="p-1.5">
                    <select value={f.type} onChange={(e) => updateField(f.id, { type: e.target.value as SchemaFieldType })} className={`${INP} font-mono`}>
                      {FIELD_TYPES.map((t) => <option key={t} value={t} className="bg-slate-900">{t}</option>)}
                    </select>
                  </td>
                  <td className="p-1.5 text-center"><input type="checkbox" checked={f.required} onChange={(e) => updateField(f.id, { required: e.target.checked })} className="accent-indigo-500 cursor-pointer" /></td>
                  <td className="p-1.5"><input value={f.example ?? ""} onChange={(e) => updateField(f.id, { example: e.target.value, mockRule: e.target.value })} placeholder="{{$uuid}} or value" className={`${INP} font-mono`} /></td>
                  <td className="p-1.5">
                    {f.type === "ref" ? (
                      <input value={f.ref ?? ""} onChange={(e) => updateField(f.id, { ref: e.target.value })} placeholder="#/$defs/Address" className={`${INP} font-mono`} />
                    ) : (
                      <input value={f.description ?? ""} onChange={(e) => updateField(f.id, { description: e.target.value })} placeholder="Field description" className={INP} />
                    )}
                  </td>
                  <td className="p-1.5 text-center">
                    <button type="button" onClick={() => setFields((prev) => prev.filter((x) => x.id !== f.id))} className="text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/70 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5"><Globe className="w-4 h-4 text-emerald-400" /><span>{tr(dict, "docsServerCardTitle", "Interactive Docs Server")}</span></span>
            <span className={`px-2 py-0.5 rounded font-mono text-[10px] border ${docsStatus?.running ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-slate-700 bg-slate-900 text-slate-400"}`}>
              {docsStatus?.running ? "RUNNING" : "STOPPED"}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <input value={docsTitle} onChange={(e) => setDocsTitle(e.target.value)} placeholder="Portal title" className={`${INP} col-span-2`} />
            <input type="number" min={1024} max={65535} value={docsPort} onChange={(e) => setDocsPort(Number(e.target.value) || 4780)} className={`${INP} font-mono`} />
          </div>
          <div className="flex items-center gap-3 text-[11px] text-slate-300">
            <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={allowTryIt} onChange={(e) => setAllowTryIt(e.target.checked)} className="accent-indigo-500" /><span>Try-It Live</span></label>
            <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={bindLan} onChange={(e) => setBindLan(e.target.checked)} className="accent-indigo-500" /><span>Share on LAN</span></label>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy !== null} onClick={() => void handleToggleDocs()} className={`px-3 py-1.5 rounded-md font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 ${docsStatus?.running ? "bg-rose-600 hover:bg-rose-500" : "bg-emerald-600 hover:bg-emerald-500"}`}>
              {busy === "docs" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : docsStatus?.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{docsStatus?.running ? tr(dict, "stop", "Stop") : tr(dict, "start", "Start")}</span>
            </button>
            {docsStatus?.running && activeDocsUrl && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(activeDocsUrl);
                  setCopiedUrl(true);
                  window.setTimeout(() => setCopiedUrl(false), 1400);
                }}
                className="flex-1 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 hover:border-indigo-500 font-mono text-[11px] text-sky-300 inline-flex items-center justify-between gap-1.5 truncate cursor-pointer"
              >
                <span className="truncate">{activeDocsUrl}</span>
                {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <Copy className="w-3.5 h-3.5 shrink-0" />}
              </button>
            )}
          </div>
        </div>

        <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/70 space-y-2.5">
          <div className="font-semibold text-slate-100 inline-flex items-center gap-1.5">
            <FolderGit2 className="w-4 h-4 text-indigo-400" />
            <span>{tr(dict, "gitTextCardTitle", "Git Plain-Text Workspace")}</span>
          </div>
          <input value={workspaceDir} onChange={(e) => setWorkspaceDir(e.target.value)} placeholder="/path/to/git-workspace" className={`${INP} font-mono`} />
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy !== null || !workspaceDir.trim()} onClick={() => void handleGitExport()} className="flex-1 px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">
              {busy === "git-exp" ? "..." : tr(dict, "gitTextExportBtn", "Export Directory")}
            </button>
            <button type="button" disabled={busy !== null || !workspaceDir.trim()} onClick={() => void handleGitImport()} className="flex-1 px-3 py-1.5 rounded-md border border-slate-700 bg-slate-900 hover:border-indigo-500 disabled:opacity-40 text-slate-200 font-semibold cursor-pointer">
              {busy === "git-imp" ? "..." : tr(dict, "gitTextImportBtn", "Import Directory")}
            </button>
          </div>
          {gitSummary && <div className="text-[11px] font-mono text-slate-300 truncate">{gitSummary}</div>}
        </div>
      </div>
    </div>
  );
}
