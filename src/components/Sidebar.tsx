import { Clock, FolderGit2, FolderOpen, Import, Plus, Search, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict, Locale } from "../i18n";
import type { CollectionFile, HistoryEntry, HttpRequestSpec } from "../types/api";
import { formatMs, methodBadgeClass, statusBadgeClass } from "../utils/format";
import { SidebarCollectionCard } from "./SidebarCollectionCard";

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
  onDuplicateRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onDeleteRequest: (collectionId: string, requestId: string) => void;
  onRenameCollection: (collectionId: string, newName: string) => void;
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
  onDuplicateRequest,
  onDeleteRequest,
  onRenameCollection,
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
  const [searchQuery, setSearchQuery] = useState("");

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const filteredCollections = useMemo(() => {
    if (!trimmedQuery) {
      return collections.map((col) => ({ col, requests: col.requests }));
    }
    const out: { col: CollectionFile; requests: HttpRequestSpec[] }[] = [];
    for (const col of collections) {
      const colMatches = col.name.toLowerCase().includes(trimmedQuery);
      const matchingReqs = col.requests.filter(
        (r) =>
          r.name.toLowerCase().includes(trimmedQuery) ||
          r.method.toLowerCase().includes(trimmedQuery) ||
          r.url.toLowerCase().includes(trimmedQuery)
      );
      if (colMatches) {
        out.push({ col, requests: matchingReqs.length > 0 ? matchingReqs : col.requests });
      } else if (matchingReqs.length > 0) {
        out.push({ col, requests: matchingReqs });
      }
    }
    return out;
  }, [collections, trimmedQuery]);

  const isExpanded = (id: string) => (trimmedQuery ? true : (expanded[id] ?? true));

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

        {tab === "collections" && (
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-800 bg-slate-950 focus-within:border-indigo-500/60">
            <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={dict.searchCollections}
              aria-label={dict.searchCollections}
              className="flex-1 min-w-0 bg-transparent text-xs text-slate-200 outline-none placeholder:text-slate-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label={dict.close}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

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
          filteredCollections.map(({ col, requests }) => {
            const open = isExpanded(col.id);
            return (
              <SidebarCollectionCard
                key={col.id}
                dict={dict}
                collection={col}
                requests={requests}
                open={open}
                activeRequestId={activeRequestId}
                onToggleOpen={() => setExpanded((prev) => ({ ...prev, [col.id]: !open }))}
                onSelectRequest={onSelectRequest}
                onCreateRequest={onCreateRequest}
                onDuplicateRequest={onDuplicateRequest}
                onDeleteRequest={onDeleteRequest}
                onRenameCollection={onRenameCollection}
                onExportCollection={onExportCollection}
                onRequestTrashCollection={onRequestTrashCollection}
              />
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
