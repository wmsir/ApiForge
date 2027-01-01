import {
  CheckSquare, Clock, Folder, FolderOpen, Layers, RotateCcw, Search, SlidersHorizontal, Square, Trash2, X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { CollectionFile, EndpointStatusTag, HttpRequestSpec } from "../../types/api";
import type { BatchMutationSpec, TrashedItem, TrashedItemKind } from "../../types/v080";
import { methodBadgeClass } from "../../utils/format";
import {
  applyBatchMutation, deleteTrashItem, emptyTrash, loadTrashItems, restoreTrashItem,
} from "../../utils/trashAndBatchOps";
import { ConfirmModal } from "./ConfirmModal";

export interface TrashAndBatchModalProps {
  dict: I18nDict;
  open: boolean;
  initialTab?: "trash" | "batch";
  activeCollection?: CollectionFile | null;
  onRestoreItem?: (item: TrashedItem) => void;
  onApplyBatch?: (updatedRequests: HttpRequestSpec[], changedCount: number) => void;
  onClose: () => void;
  onNotify?: (msg: string) => void;
}

const METHODS = ["ALL", "GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const INP = "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;
const KIND_BADGE: Record<TrashedItemKind, string> = {
  collection: "border-indigo-500/40 bg-indigo-950/70 text-indigo-300",
  folder: "border-amber-500/40 bg-amber-950/70 text-amber-300",
  request: "border-emerald-500/40 bg-emerald-950/70 text-emerald-300",
};

export function TrashAndBatchModal({
  dict, open, initialTab = "trash", activeCollection, onRestoreItem, onApplyBatch, onClose, onNotify,
}: TrashAndBatchModalProps) {
  const titleId = useId();
  const [tab, setTab] = useState<"trash" | "batch">(initialTab);
  const [trashItems, setTrashItems] = useState<TrashedItem[]>([]);
  const [trashQuery, setTrashQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | TrashedItemKind>("all");
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const [methodFilter, setMethodFilter] = useState<(typeof METHODS)[number]>("ALL");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [baseFrom, setBaseFrom] = useState("");
  const [baseTo, setBaseTo] = useState("");
  const [addHdrKey, setAddHdrKey] = useState("");
  const [addHdrVal, setAddHdrVal] = useState("");
  const [addHdrOverwrite, setAddHdrOverwrite] = useState(true);
  const [removeHdrKey, setRemoveHdrKey] = useState("");
  const [statusTagMode, setStatusTagMode] = useState<"__keep__" | EndpointStatusTag>("__keep__");
  const [timeoutInput, setTimeoutInput] = useState("");

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setTrashItems(loadTrashItems());
    setSelectedIds(new Set((activeCollection?.requests ?? []).map((r) => r.id)));
  }, [open, initialTab, activeCollection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const filteredTrash = useMemo(() => {
    const q = trashQuery.trim().toLowerCase();
    return trashItems.filter((item) =>
      (kindFilter === "all" || item.kind === kindFilter) &&
      (!q || item.name.toLowerCase().includes(q) || (item.collectionName ?? "").toLowerCase().includes(q) || item.kind.includes(q)),
    );
  }, [trashItems, trashQuery, kindFilter]);

  const requests = activeCollection?.requests ?? [];
  const filteredRequests = useMemo(
    () => (methodFilter === "ALL" ? requests : requests.filter((r) => r.method.toUpperCase() === methodFilter)),
    [requests, methodFilter],
  );

  const batchSpec = useMemo<BatchMutationSpec>(() => {
    const spec: BatchMutationSpec = {};
    if (baseFrom.trim()) spec.replaceBaseUrl = { from: baseFrom.trim(), to: baseTo };
    if (addHdrKey.trim()) spec.addHeader = { key: addHdrKey.trim(), value: addHdrVal, overwrite: addHdrOverwrite };
    if (removeHdrKey.trim()) spec.removeHeader = removeHdrKey.trim();
    if (statusTagMode !== "__keep__") spec.setStatusTag = statusTagMode;
    const parsedTimeout = Number(timeoutInput);
    if (timeoutInput.trim() && Number.isFinite(parsedTimeout) && parsedTimeout > 0) spec.setTimeoutMs = parsedTimeout;
    return spec;
  }, [baseFrom, baseTo, addHdrKey, addHdrVal, addHdrOverwrite, removeHdrKey, statusTagMode, timeoutInput]);

  const preview = useMemo(() => applyBatchMutation(requests, selectedIds, batchSpec), [requests, selectedIds, batchSpec]);

  if (!open) return null;

  const handleRestore = (item: TrashedItem) => {
    const restored = restoreTrashItem(item.id);
    if (!restored) return;
    setTrashItems(loadTrashItems());
    onRestoreItem?.(restored);
    onNotify?.(tr(dict, "trashRestoredMsg", `Restored "${restored.name}".`));
  };

  const handlePermDelete = (item: TrashedItem) => {
    if (!deleteTrashItem(item.id)) return;
    setTrashItems(loadTrashItems());
    onNotify?.(tr(dict, "trashDeletedMsg", `Permanently deleted "${item.name}".`));
  };

  const handleEmptyTrash = () => {
    emptyTrash();
    setTrashItems([]);
    setConfirmEmpty(false);
    onNotify?.(tr(dict, "trashEmptiedMsg", "Recycle bin emptied."));
  };

  const toggleReq = (id: string) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const handleApplyBatch = () => {
    if (preview.changedCount === 0) return;
    onApplyBatch?.(preview.updated, preview.changedCount);
    onNotify?.(tr(dict, "batchAppliedMsg", `Updated ${preview.changedCount} request(s).`));
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop, rgba(2,6,23,0.75))" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-4xl rounded-xl border border-slate-700 bg-slate-900 text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[86vh] text-xs">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-400" />
              <h3 id={titleId} className="text-sm font-semibold text-slate-100">{tr(dict, "trashBatchTitle", "Recycle Bin & Batch Operations")}</h3>
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5">
                <button type="button" onClick={() => setTab("trash")} className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer ${tab === "trash" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{tr(dict, "tabRecycleBin", "Recycle Bin")}</span>
                  <span className="font-mono text-[10px] opacity-80">({trashItems.length})</span>
                </button>
                <button type="button" onClick={() => setTab("batch")} className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer ${tab === "batch" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200"}`}>
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>{tr(dict, "tabBatchOps", "Batch Operations")}</span>
                </button>
              </div>
              <button type="button" onClick={onClose} aria-label={tr(dict, "close", "Close")} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
          </div>

          {tab === "trash" ? (
            <>
              <div className="px-4 pt-3 pb-2 flex items-center justify-between gap-2 flex-wrap border-b border-slate-800/80">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-2" />
                  <input value={trashQuery} onChange={(e) => setTrashQuery(e.target.value)} placeholder={tr(dict, "trashSearchPh", "Search deleted collections, folders, or requests...")} className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
                </div>
                <div className="flex items-center gap-1">
                  {(["all", "collection", "folder", "request"] as const).map((k) => (
                    <button key={k} type="button" onClick={() => setKindFilter(k)} className={`px-2 py-1 rounded border text-[11px] capitalize cursor-pointer ${kindFilter === k ? "border-indigo-500/60 bg-indigo-950 text-indigo-300" : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"}`}>{k}</button>
                  ))}
                </div>
              </div>
              <div className="flex-1 overflow-y-auto p-4 space-y-2">
                {filteredTrash.length === 0 ? (
                  <div className="py-12 text-center text-slate-500">{tr(dict, "trashEmpty", "Recycle bin is empty. Deleted items stay recoverable for 30 days.")}</div>
                ) : filteredTrash.map((item) => {
                  const daysLeft = Math.max(1, Math.ceil((item.expiresAtMs - Date.now()) / 86_400_000));
                  return (
                    <div key={item.id} className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/70 flex items-center justify-between gap-3 flex-wrap">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] uppercase ${KIND_BADGE[item.kind]}`}>{item.kind}</span>
                          <span className="font-semibold text-slate-100 truncate">{item.name}</span>
                          {item.collectionName && <span className="text-[11px] text-slate-400 inline-flex items-center gap-1"><Folder className="w-3 h-3" />{item.collectionName}</span>}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 inline-flex items-center gap-2">
                          <Clock className="w-3 h-3" /><span>{new Date(item.deletedAtMs).toLocaleString()}</span><span>·</span><span>{daysLeft}d left</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button type="button" onClick={() => handleRestore(item)} className="px-2.5 py-1 rounded-md border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-900/70 font-medium inline-flex items-center gap-1 cursor-pointer">
                          <RotateCcw className="w-3 h-3" /><span>{tr(dict, "restore", "Restore")}</span>
                        </button>
                        <button type="button" onClick={() => handlePermDelete(item)} className="px-2 py-1 rounded-md border border-rose-500/30 bg-rose-950/40 text-rose-300 hover:bg-rose-950 inline-flex items-center gap-1 cursor-pointer" title={tr(dict, "deletePermanently", "Delete permanently")}>
                          <Trash2 className="w-3 h-3" /><span>{tr(dict, "delete", "Delete")}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between gap-2">
                <button type="button" disabled={trashItems.length === 0} onClick={() => setConfirmEmpty(true)} className="px-3 py-1.5 rounded-md border border-rose-500/40 bg-rose-950/50 text-rose-300 hover:bg-rose-950 disabled:opacity-40 cursor-pointer">{tr(dict, "emptyTrash", "Empty Trash")}</button>
                <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-md border border-slate-700 text-slate-200 hover:border-indigo-500/60 cursor-pointer">{tr(dict, "close", "Close")}</button>
              </div>
            </>
          ) : (
            <>
              <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-800 overflow-hidden">
                <div className="lg:col-span-7 flex flex-col min-h-0">
                  <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1 flex-wrap">
                      {METHODS.map((m) => (
                        <button key={m} type="button" onClick={() => setMethodFilter(m)} className={`px-1.5 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${methodFilter === m ? "border-indigo-500 bg-indigo-950 text-indigo-300" : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"}`}>{m}</button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <button type="button" onClick={() => setSelectedIds(new Set(filteredRequests.map((r) => r.id)))} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 cursor-pointer">{tr(dict, "selectAll", "All")}</button>
                      <button type="button" onClick={() => setSelectedIds(new Set())} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 cursor-pointer">{tr(dict, "selectNone", "None")}</button>
                      <span className="font-mono text-indigo-300">{selectedIds.size}/{requests.length}</span>
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
                    {!activeCollection || requests.length === 0 ? (
                      <div className="py-10 text-center text-slate-500 inline-flex flex-col items-center gap-1.5 w-full">
                        <FolderOpen className="w-5 h-5 text-slate-600" />
                        <span>{tr(dict, "batchNoCollection", "Select a collection with requests to run batch mutations.")}</span>
                      </div>
                    ) : filteredRequests.map((req) => {
                      const checked = selectedIds.has(req.id);
                      return (
                        <button key={req.id} type="button" onClick={() => toggleReq(req.id)} className={`w-full text-left px-2.5 py-1.5 rounded-lg border flex items-center gap-2 cursor-pointer ${checked ? "border-indigo-500/50 bg-indigo-950/40" : "border-slate-800 bg-slate-950/50 hover:border-slate-700"}`}>
                          {checked ? <CheckSquare className="w-3.5 h-3.5 text-indigo-400 shrink-0" /> : <Square className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                          <span className={`px-1.5 py-0.2 rounded border font-mono text-[10px] font-bold shrink-0 ${methodBadgeClass(req.method)}`}>{req.method}</span>
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-100 truncate">{req.name}</div>
                            <div className="font-mono text-[10px] text-slate-400 truncate">{req.url}</div>
                          </div>
                          {req.statusTag && <span className="px-1.5 py-0.2 rounded bg-slate-800 text-[10px] text-slate-300 shrink-0">{req.statusTag}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="lg:col-span-5 overflow-y-auto p-3.5 space-y-3 bg-slate-950/40">
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-300">{tr(dict, "batchReplaceBase", "Replace Base URL Prefix")}</div>
                    <input value={baseFrom} onChange={(e) => setBaseFrom(e.target.value)} placeholder="https://dev.api.local" className={INP} />
                    <input value={baseTo} onChange={(e) => setBaseTo(e.target.value)} placeholder="https://staging.api.local" className={INP} />
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-300">{tr(dict, "batchAddHeader", "Add / Update Header")}</span>
                      <label className="inline-flex items-center gap-1 text-slate-400 cursor-pointer">
                        <input type="checkbox" checked={addHdrOverwrite} onChange={(e) => setAddHdrOverwrite(e.target.checked)} className="accent-indigo-500" />
                        <span>{tr(dict, "overwrite", "Overwrite")}</span>
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input value={addHdrKey} onChange={(e) => setAddHdrKey(e.target.value)} placeholder="X-Tenant-Id" className={INP} />
                      <input value={addHdrVal} onChange={(e) => setAddHdrVal(e.target.value)} placeholder="acme" className={INP} />
                    </div>
                  </div>
                  <label className="block space-y-1">
                    <span className="text-[11px] font-semibold text-slate-300">{tr(dict, "batchRemoveHeader", "Remove Header by Key")}</span>
                    <input value={removeHdrKey} onChange={(e) => setRemoveHdrKey(e.target.value)} placeholder="X-Legacy-Token" className={INP} />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-1">
                      <span className="block text-[11px] font-semibold text-slate-300">{tr(dict, "batchStatusTag", "Lifecycle Tag")}</span>
                      <select value={statusTagMode} onChange={(e) => setStatusTagMode(e.target.value as "__keep__" | EndpointStatusTag)} className={INP}>
                        <option value="__keep__">{tr(dict, "unchanged", "— Keep —")}</option>
                        <option value="">{tr(dict, "clear", "Clear Tag")}</option>
                        <option value="developing">developing</option>
                        <option value="testing">testing</option>
                        <option value="completed">completed</option>
                        <option value="deprecated">deprecated</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="block text-[11px] font-semibold text-slate-300">{tr(dict, "batchTimeout", "Timeout (ms)")}</span>
                      <input type="number" min={100} max={300000} value={timeoutInput} onChange={(e) => setTimeoutInput(e.target.value)} placeholder="15000" className={INP} />
                    </label>
                  </div>
                </div>
              </div>

              <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap">
                <div className="font-mono text-[11px] text-slate-300">
                  {tr(dict, "batchPreviewLabel", "Preview impact")}:{" "}
                  <span className={preview.changedCount > 0 ? "text-emerald-300 font-bold" : "text-slate-500"}>
                    {preview.changedCount} {tr(dict, "requestsAffected", "request(s) will be updated")}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-md border border-slate-700 text-slate-200 hover:border-indigo-500/60 cursor-pointer">{tr(dict, "close", "Close")}</button>
                  <button type="button" disabled={selectedIds.size === 0 || preview.changedCount === 0} onClick={handleApplyBatch} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">
                    {tr(dict, "batchApplyBtn", "Apply Changes")} ({preview.changedCount})
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {confirmEmpty && (
        <ConfirmModal
          dict={dict}
          title={tr(dict, "emptyTrash", "Empty Trash")}
          message={tr(dict, "confirmEmptyTrash", "Permanently remove all items in the Recycle Bin? This action cannot be undone.")}
          confirmLabel={tr(dict, "emptyTrash", "Empty Trash")}
          onConfirm={handleEmptyTrash}
          onCancel={() => setConfirmEmpty(false)}
        />
      )}
    </>
  );
}
