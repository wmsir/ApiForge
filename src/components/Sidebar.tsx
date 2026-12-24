import { BookmarkPlus, Clock, FolderGit2, FolderOpen, Import, Plus, Search, X } from "lucide-react";
import { useMemo, useState, type RefObject } from "react";
import type { I18nDict, Locale } from "../i18n";
import type { CollectionFile, HistoryEntry, HttpRequestSpec } from "../types/api";
import { formatMs, methodBadgeClass, statusBadgeClass } from "../utils/format";
import { SidebarCollectionCard } from "./SidebarCollectionCard";

interface SidebarProps {
  dict: I18nDict;
  locale: Locale;
  collapsed?: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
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
  onOpenCollectionSettings: (collection: CollectionFile) => void;
  onExportCollection: (collectionId: string) => void;
  onRequestTrashCollection: (collection: CollectionFile) => void;
  onChooseWorkspace: () => void;
  onOpenImport: () => void;
  onSelectHistory: (entry: HistoryEntry) => void;
  onSaveHistoryToCollection?: (entry: HistoryEntry) => void;
  onClearHistory: () => void;
}

export function Sidebar(props: SidebarProps) {
  const { dict, locale, collapsed = false, mobileOpen = false, onCloseMobile, workspacePath, collections, history } = props;
  const [tab, setTab] = useState<"collections" | "history">("collections");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [addingCol, setAddingCol] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [historyQuery, setHistoryQuery] = useState("");

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const trimmedHistoryQuery = historyQuery.trim().toLowerCase();

  const filteredHistory = useMemo(() => {
    if (!trimmedHistoryQuery) return history;
    return history.filter(
      (h) =>
        h.method.toLowerCase().includes(trimmedHistoryQuery) ||
        h.url.toLowerCase().includes(trimmedHistoryQuery) ||
        String(h.status).includes(trimmedHistoryQuery)
    );
  }, [history, trimmedHistoryQuery]);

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
      if (colMatches) out.push({ col, requests: matchingReqs.length > 0 ? matchingReqs : col.requests });
      else if (matchingReqs.length > 0) out.push({ col, requests: matchingReqs });
    }
    return out;
  }, [collections, trimmedQuery]);

  const isExpanded = (id: string) => (trimmedQuery ? true : (expanded[id] ?? true));

  const submitNewCol = () => {
    const trimmed = newColName.trim();
    if (!trimmed) return;
    props.onCreateCollection(trimmed);
    setNewColName("");
    setAddingCol(false);
  };

  return (
    <>
      {mobileOpen && onCloseMobile && (
        <div
          aria-hidden="true"
          onClick={onCloseMobile}
          className="fixed inset-0 z-40 md:hidden"
          style={{ backgroundColor: "var(--af-backdrop)" }}
        />
      )}
      <aside
        className={`${
          mobileOpen ? "fixed inset-y-0 start-0 z-50 flex shadow-2xl" : "hidden"
        } ${collapsed ? "md:hidden" : "md:static md:z-auto md:flex md:shadow-none"} w-68 max-w-[85vw] shrink-0 border-e border-slate-800 bg-slate-900 flex-col min-h-0 select-none`}
      >
        <div className="p-2.5 border-b border-slate-800 space-y-2">
          <div className="flex items-center gap-1.5">
            <div className="flex-1 flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
              {(["collections", "history"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                  className={`flex-1 py-1 text-xs font-medium rounded-md flex items-center justify-center gap-1 cursor-pointer ${
                    tab === t ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {t === "collections" ? <FolderGit2 className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                  <span>{t === "collections" ? dict.collections : dict.history}</span>
                </button>
              ))}
            </div>
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label={dict.close}
                className="md:hidden p-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={props.onOpenImport}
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

          <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-800 bg-slate-950 focus-within:border-indigo-500/60">
            <Search className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <input
              ref={props.searchInputRef}
              value={tab === "collections" ? searchQuery : historyQuery}
              onChange={(e) =>
                tab === "collections"
                  ? setSearchQuery(e.target.value)
                  : setHistoryQuery(e.target.value)
              }
              placeholder={tab === "collections" ? dict.searchCollections : dict.searchHistory}
              aria-label={tab === "collections" ? dict.searchCollections : dict.searchHistory}
              className="flex-1 min-w-0 bg-transparent text-xs text-slate-200 outline-none placeholder:text-slate-500"
            />
            {(tab === "collections" ? searchQuery : historyQuery) && (
              <button
                type="button"
                onClick={() => (tab === "collections" ? setSearchQuery("") : setHistoryQuery(""))}
                aria-label={dict.close}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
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
            filteredCollections.map(({ col, requests }) => {
              const open = isExpanded(col.id);
              return (
                <SidebarCollectionCard
                  key={col.id}
                  dict={dict}
                  collection={col}
                  requests={requests}
                  open={open}
                  activeRequestId={props.activeRequestId}
                  onToggleOpen={() => setExpanded((prev) => ({ ...prev, [col.id]: !open }))}
                  onSelectRequest={props.onSelectRequest}
                  onCreateRequest={props.onCreateRequest}
                  onDuplicateRequest={props.onDuplicateRequest}
                  onDeleteRequest={props.onDeleteRequest}
                  onRenameCollection={props.onRenameCollection}
                  onOpenCollectionSettings={props.onOpenCollectionSettings}
                  onExportCollection={props.onExportCollection}
                  onRequestTrashCollection={props.onRequestTrashCollection}
                />
              );
            })
          ) : (
            <div className="space-y-1.5">
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={props.onClearHistory}
                  className="w-full py-1 text-[11px] text-slate-400 hover:text-rose-400 border border-slate-800 rounded cursor-pointer"
                >
                  {dict.clearHistory}
                </button>
              )}
              {filteredHistory.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6">{dict.noHistory}</p>
              ) : (
                filteredHistory.map((h) => (
                  <div
                    key={h.id}
                    className="group p-2 rounded-lg border border-slate-800 bg-slate-950/60 hover:border-indigo-500/40 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => props.onSelectHistory(h)}
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-start cursor-pointer"
                      >
                        <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(h.method)}`}>
                          {h.method}
                        </span>
                        <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0 ${statusBadgeClass(h.status)}`}>
                          {h.status} · {formatMs(h.durationMs, locale)}
                        </span>
                      </button>
                      {props.onSaveHistoryToCollection && (
                        <button
                          type="button"
                          onClick={() => props.onSaveHistoryToCollection?.(h)}
                          title={dict.saveToCollection}
                          aria-label={dict.saveToCollection}
                          className="p-0.5 text-slate-500 hover:text-indigo-400 opacity-0 group-hover:opacity-100 focus:opacity-100 cursor-pointer shrink-0"
                        >
                          <BookmarkPlus className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => props.onSelectHistory(h)}
                      className="w-full text-start text-[11px] font-mono text-slate-300 truncate cursor-pointer block"
                    >
                      {h.url}
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className="p-2.5 border-t border-slate-800 bg-slate-950/60">
          <button
            type="button"
            onClick={props.onChooseWorkspace}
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
    </>
  );
}