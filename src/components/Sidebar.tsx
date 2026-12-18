import {
  ChevronDown,
  ChevronRight,
  Clock,
  FileOutput,
  FolderGit2,
  FolderOpen,
  Import,
  Plus,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import type { I18nDict, Locale } from "../i18n";
import type { CollectionFile, HistoryEntry, HttpRequestSpec } from "../types/api";
import { formatMs, methodBadgeClass, statusBadgeClass } from "../utils/format";

interface SidebarProps {
  dict: I18nDict;
  locale: Locale;
  workspacePath: string;
  collections: CollectionFile[];
  history: HistoryEntry[];
  activeRequestId: string;
  onSelectRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onCreateCollection: (name: string) => void;
  onCreateRequest: (collectionId: string) => void;
  onExportCollection: (collectionId: string) => void;
  onRequestTrashCollection: (collection: CollectionFile) => void;
  onChooseWorkspace: () => void;
  onOpenImport: () => void;
  onSelectHistory: (entry: HistoryEntry) => void;
  onClearHistory: () => void;
}

export function Sidebar({
  dict,
  locale,
  workspacePath,
  collections,
  history,
  activeRequestId,
  onSelectRequest,
  onCreateCollection,
  onCreateRequest,
  onExportCollection,
  onRequestTrashCollection,
  onChooseWorkspace,
  onOpenImport,
  onSelectHistory,
  onClearHistory,
}: SidebarProps) {
  const [tab, setTab] = useState<"collections" | "history">("collections");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addingCol, setAddingCol] = useState(false);
  const [newColName, setNewColName] = useState("");

  const isExpanded = (id: string) => expanded[id] ?? true;

  const submitNewCol = () => {
    const trimmed = newColName.trim();
    if (!trimmed) return;
    onCreateCollection(trimmed);
    setNewColName("");
    setAddingCol(false);
  };

  return (
    <aside className="w-68 shrink-0 border-e border-slate-800 bg-slate-900 flex flex-col min-h-0 select-none">
      <div className="p-2.5 border-b border-slate-800 space-y-2">
        <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
          <button
            type="button"
            aria-pressed={tab === "collections"}
            onClick={() => setTab("collections")}
            className={`flex-1 py-1 text-xs font-medium rounded-md flex items-center justify-center gap-1 cursor-pointer ${
              tab === "collections" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <FolderGit2 className="w-3.5 h-3.5" />
            <span>{dict.collections}</span>
          </button>
          <button
            type="button"
            aria-pressed={tab === "history"}
            onClick={() => setTab("history")}
            className={`flex-1 py-1 text-xs font-medium rounded-md flex items-center justify-center gap-1 cursor-pointer ${
              tab === "history" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>{dict.history}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenImport}
            className="flex-1 py-1.5 px-2 rounded-md border border-slate-700 bg-slate-950 hover:border-indigo-500/60 text-xs text-slate-200 flex items-center justify-center gap-1 cursor-pointer"
          >
            <Import className="w-3.5 h-3.5 text-indigo-400" />
            <span className="truncate">{dict.importSpec}</span>
          </button>
          <button
            type="button"
            onClick={() => setAddingCol((v) => !v)}
            title={dict.newCollection}
            aria-label={dict.newCollection}
            className="p-1.5 rounded-md border border-slate-700 bg-slate-950 hover:border-indigo-500/60 text-slate-300 hover:text-indigo-400 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {addingCol && (
          <div className="flex gap-1">
            <input
              value={newColName}
              onChange={(e) => setNewColName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submitNewCol()}
              placeholder={dict.newCollection}
              aria-label={dict.newCollection}
              className="flex-1 px-2 py-1 text-xs rounded border border-indigo-500/60 bg-slate-950 text-slate-100 outline-none"
              autoFocus
            />
            <button
              type="button"
              onClick={submitNewCol}
              className="px-2 py-1 text-xs rounded bg-indigo-500 text-white cursor-pointer"
            >
              {dict.confirm}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {tab === "collections" ? (
          collections.map((col) => {
            const open = isExpanded(col.id);
            return (
              <div key={col.id} className="rounded-lg border border-slate-800/80 bg-slate-950/60">
                <div className="px-2 py-1.5 flex items-center justify-between gap-1 group">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setExpanded((prev) => ({ ...prev, [col.id]: !open }))}
                    className="flex items-center gap-1 text-xs font-medium text-slate-200 min-w-0 flex-1 text-start cursor-pointer"
                  >
                    {open ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    )}
                    <span className="truncate">{col.name}</span>
                  </button>
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                    <button
                      type="button"
                      onClick={() => onCreateRequest(col.id)}
                      title={dict.newRequest}
                      aria-label={dict.newRequest}
                      className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onExportCollection(col.id)}
                      title={dict.exportCollection}
                      aria-label={dict.exportCollection}
                      className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
                    >
                      <FileOutput className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRequestTrashCollection(col)}
                      title={dict.trashCollection}
                      aria-label={dict.trashCollection}
                      className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {open && (
                  <div className="px-1.5 pb-1.5 space-y-0.5">
                    {col.requests.map((req) => {
                      const active = req.id === activeRequestId;
                      return (
                        <button
                          key={req.id}
                          type="button"
                          onClick={() => onSelectRequest(col.id, req)}
                          className={`w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-start text-xs transition-colors cursor-pointer ${
                            active
                              ? "bg-indigo-950 text-indigo-300 border border-indigo-500/40"
                              : "text-slate-300 hover:bg-slate-800/70 border border-transparent"
                          }`}
                        >
                          <span
                            className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(req.method)}`}
                          >
                            {req.method}
                          </span>
                          <span className="truncate">{req.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <div className="space-y-1.5">
            {history.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                className="w-full py-1 text-[11px] text-slate-400 hover:text-rose-400 border border-slate-800 rounded cursor-pointer"
              >
                {dict.clearHistory}
              </button>
            )}
            {history.length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-6">{dict.noHistory}</p>
            ) : (
              history.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => onSelectHistory(h)}
                  className="w-full p-2 rounded-lg border border-slate-800 bg-slate-950/60 hover:border-indigo-500/40 text-start space-y-1 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border ${methodBadgeClass(h.method)}`}
                    >
                      {h.method}
                    </span>
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${statusBadgeClass(h.status)}`}
                    >
                      {h.status} · {formatMs(h.durationMs, locale)}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-300 truncate">{h.url}</div>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <div className="p-2.5 border-t border-slate-800 bg-slate-950/60">
        <button
          type="button"
          onClick={onChooseWorkspace}
          className="w-full flex items-center gap-2 text-start text-[11px] text-slate-400 hover:text-indigo-400 cursor-pointer"
          title={workspacePath}
          aria-label={dict.chooseWorkspace}
        >
          <FolderOpen className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-slate-300">{dict.workspaceDir}</div>
            <div className="font-mono truncate text-[10px] text-slate-500">{workspacePath}</div>
          </div>
        </button>
      </div>
    </aside>
  );
}
