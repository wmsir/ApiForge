import { ChevronsDownUp, ChevronsUpDown, Clock, FolderGit2, FolderOpen, Import, Plus, Search, X } from "lucide-react";
import { useMemo, useState, type RefObject } from "react";
import type { I18nDict, Locale } from "../i18n";
import type { CollectionFile, HistoryEntry, HttpRequestSpec } from "../types/api";
import { SidebarCollectionCard } from "./SidebarCollectionCard";
import { SidebarHistoryList } from "./SidebarHistoryList";

const METHOD_FILTERS = ["ALL", "GET", "POST", "PUT", "DELETE"] as const;

interface SidebarProps {
  dict: I18nDict;
  locale: Locale;
  widthPx?: number;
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
  onCreateRequest: (collectionId: string, folderPrefix?: string) => void;
  onRenameRequest?: (collectionId: string, requestId: string, newName: string) => void;
  onCopyCurlRequest?: (collectionId: string, req: HttpRequestSpec) => void;
  onDuplicateRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onDeleteRequest: (collectionId: string, requestId: string) => void;
  onRenameCollection: (collectionId: string, newName: string) => void;
  onOpenCollectionSettings: (collection: CollectionFile) => void;
  onExportCollection: (collectionId: string) => void;
  onRequestTrashCollection: (collection: CollectionFile) => void;
  onReorderRequest?: (collectionId: string, fromId: string, toId: string) => void;
  onMoveRequestToFolder?: (collectionId: string, reqId: string, folderPath: string) => void;
  onOpenFolderSettings?: (collectionId: string, folderPath: string) => void;
  onChooseWorkspace: () => void;
  onOpenImport: () => void;
  onSelectHistory: (entry: HistoryEntry) => void;
  onSaveHistoryToCollection?: (entry: HistoryEntry) => void;
  onClearHistory: () => void;
}

export function Sidebar(props: SidebarProps) {
  const { dict, locale, widthPx = 272, collapsed = false, mobileOpen = false, onCloseMobile, workspacePath, collections, history } = props;
  const [tab, setTab] = useState<"collections" | "history">("collections");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [collapseAllToken, setCollapseAllToken] = useState(0);
  const [expandAllToken, setExpandAllToken] = useState(0);
  const [methodFilter, setMethodFilter] = useState<(typeof METHOD_FILTERS)[number]>("ALL");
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
    const out: { col: CollectionFile; requests: HttpRequestSpec[] }[] = [];
    for (const col of collections) {
      const colMatches = Boolean(trimmedQuery) && col.name.toLowerCase().includes(trimmedQuery);
      const matchingReqs = col.requests.filter((r) => {
        if (methodFilter !== "ALL" && r.method.toUpperCase() !== methodFilter) return false;
        if (!trimmedQuery) return true;
        return (
          r.name.toLowerCase().includes(trimmedQuery) ||
          r.method.toLowerCase().includes(trimmedQuery) ||
          r.url.toLowerCase().includes(trimmedQuery)
        );
      });
      if (!trimmedQuery && methodFilter === "ALL") out.push({ col, requests: col.requests });
      else if (colMatches && methodFilter === "ALL") out.push({ col, requests: matchingReqs.length > 0 ? matchingReqs : col.requests });
      else if (matchingReqs.length > 0) out.push({ col, requests: matchingReqs });
    }
    return out;
  }, [collections, trimmedQuery, methodFilter]);

  const isExpanded = (id: string) => (trimmedQuery || methodFilter !== "ALL" ? true : (expanded[id] ?? true));

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    for (const c of collections) next[c.id] = true;
    setExpanded(next);
    setExpandAllToken((t) => t + 1);
  };

  const collapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const c of collections) next[c.id] = false;
    setExpanded(next);
    setCollapseAllToken((t) => t + 1);
  };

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
        style={{ width: mobileOpen ? undefined : `${widthPx}px` }}
        className={`${
          mobileOpen ? "fixed inset-y-0 start-0 z-50 flex shadow-2xl w-72" : "hidden"
        } ${collapsed ? "md:hidden" : "md:static md:z-auto md:flex md:shadow-none"} max-w-[85vw] shrink-0 border-e border-slate-800 bg-slate-900 flex-col min-h-0 select-none`}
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

          {tab === "collections" && (
            <div className="flex items-center justify-between gap-1">
              <div className="flex items-center gap-0.5 flex-wrap">
                {METHOD_FILTERS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethodFilter(m)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold cursor-pointer ${
                      methodFilter === m
                        ? "bg-indigo-500 text-white"
                        : "bg-slate-950 text-slate-400 hover:text-slate-100 border border-slate-800"
                    }`}
                  >
                    {m === "DELETE" ? "DEL" : m}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button type="button" onClick={expandAll} title={dict.expandAll} aria-label={dict.expandAll} className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer">
                  <ChevronsUpDown className="w-3 h-3" />
                </button>
                <button type="button" onClick={collapseAll} title={dict.collapseAll} aria-label={dict.collapseAll} className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer">
                  <ChevronsDownUp className="w-3 h-3" />
                </button>
              </div>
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
                  collapseAllToken={collapseAllToken}
                  expandAllToken={expandAllToken}
                  activeRequestId={props.activeRequestId}
                  onToggleOpen={() => setExpanded((prev) => ({ ...prev, [col.id]: !open }))}
                  onSelectRequest={props.onSelectRequest}
                  onCreateRequest={props.onCreateRequest}
                  onRenameRequest={props.onRenameRequest}
                  onCopyCurlRequest={props.onCopyCurlRequest}
                  onDuplicateRequest={props.onDuplicateRequest}
                  onDeleteRequest={props.onDeleteRequest}
                  onRenameCollection={props.onRenameCollection}
                  onOpenCollectionSettings={props.onOpenCollectionSettings}
                  onExportCollection={props.onExportCollection}
                  onRequestTrashCollection={props.onRequestTrashCollection}
                  onReorderRequest={props.onReorderRequest}
                  onMoveRequestToFolder={props.onMoveRequestToFolder}
                  onOpenFolderSettings={props.onOpenFolderSettings}
                />
              );
            })
          ) : (
            <SidebarHistoryList
              dict={dict}
              locale={locale}
              totalCount={history.length}
              entries={filteredHistory}
              onSelectHistory={props.onSelectHistory}
              onSaveHistoryToCollection={props.onSaveHistoryToCollection}
              onClearHistory={props.onClearHistory}
            />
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