import {
  Check,
  ChevronDown,
  ChevronRight,
  FileOutput,
  FolderPlus,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../i18n";
import type { CollectionFile, HttpRequestSpec } from "../types/api";
import { buildRequestFolderTree } from "../utils/folderTree";
import { SidebarFolderNodes } from "./SidebarFolderNodes";

interface SidebarCollectionCardProps {
  dict: I18nDict;
  collection: CollectionFile;
  requests: HttpRequestSpec[];
  open: boolean;
  collapseAllToken?: number;
  expandAllToken?: number;
  activeRequestId: string;
  onToggleOpen: () => void;
  onSelectRequest: (collectionId: string, req: HttpRequestSpec) => void;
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
}

export function SidebarCollectionCard({
  dict,
  collection,
  requests,
  open,
  collapseAllToken = 0,
  expandAllToken = 0,
  activeRequestId,
  onToggleOpen,
  onSelectRequest,
  onCreateRequest,
  onRenameRequest,
  onCopyCurlRequest,
  onDuplicateRequest,
  onDeleteRequest,
  onRenameCollection,
  onOpenCollectionSettings,
  onExportCollection,
  onRequestTrashCollection,
  onReorderRequest,
  onMoveRequestToFolder,
  onOpenFolderSettings,
}: SidebarCollectionCardProps) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(collection.name);
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const tree = useMemo(() => buildRequestFolderTree(requests), [requests]);
  const toggleFolder = (folderId: string) =>
    setCollapsedFolders((prev) => ({ ...prev, [folderId]: !prev[folderId] }));

  useEffect(() => {
    if (expandAllToken > 0) setCollapsedFolders({});
  }, [expandAllToken]);

  useEffect(() => {
    if (collapseAllToken <= 0) return;
    const all: Record<string, boolean> = {};
    const collect = (n: typeof tree) => {
      for (const f of n.folders) { all[f.id] = true; collect(f); }
    };
    collect(tree);
    setCollapsedFolders(all);
  }, [collapseAllToken, tree]);

  const submitNewFolder = () => {
    const trimmed = newFolderName.trim();
    if (trimmed) onCreateRequest(collection.id, trimmed);
    setNewFolderName("");
    setAddingFolder(false);
  };
  const hasSharedConfig =
    Boolean(collection.auth && collection.auth.type !== "none" && collection.auth.type !== "inherit") ||
    Boolean(collection.headers?.some((h) => h.enabled && h.key.trim().length > 0));

  const commitRename = () => {
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== collection.name) {
      onRenameCollection(collection.id, trimmed);
    }
    setRenaming(false);
  };

  return (
    <div className="rounded-lg border border-slate-800/80 bg-slate-950/60">
      <div
        onDragOver={(e) => { if (onMoveRequestToFolder) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
        onDrop={(e) => {
          if (!onMoveRequestToFolder) return;
          e.preventDefault();
          try {
            const raw = e.dataTransfer.getData("application/x-apiforge-req") || e.dataTransfer.getData("text/plain");
            const d = JSON.parse(raw) as { collectionId?: string; requestId?: string };
            if (d?.collectionId === collection.id && d?.requestId) onMoveRequestToFolder(collection.id, d.requestId, "");
          } catch { /* ignore */ }
        }}
        className="px-2 py-1.5 flex items-center justify-between gap-1 group"
      >
        {renaming ? (
          <div className="flex items-center gap-1 flex-1 min-w-0">
            <input
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename();
                else if (e.key === "Escape") {
                  setDraftName(collection.name);
                  setRenaming(false);
                }
              }}
              onBlur={commitRename}
              aria-label={dict.renameCollection}
              className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-indigo-500/60 bg-slate-950 text-slate-100 outline-none"
              autoFocus
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={commitRename}
              aria-label={dict.confirm}
              className="p-0.5 text-emerald-400 hover:text-emerald-300 cursor-pointer"
            >
              <Check className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggleOpen}
            className="flex items-center gap-1 text-xs font-medium text-slate-200 min-w-0 flex-1 text-start cursor-pointer"
          >
            {open ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            )}
            <span className="truncate">{collection.name}</span>
          </button>
        )}

        {!renaming && (
          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
            <button
              type="button"
              onClick={() => {
                setDraftName(collection.name);
                setRenaming(true);
              }}
              title={dict.renameCollection}
              aria-label={dict.renameCollection}
              className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onOpenCollectionSettings(collection)}
              title={dict.collectionSettings}
              aria-label={dict.collectionSettings}
              className={`p-1 cursor-pointer ${
                hasSharedConfig ? "text-indigo-400 hover:text-indigo-300" : "text-slate-400 hover:text-indigo-400"
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => setAddingFolder((v) => !v)}
              title={dict.newFolder}
              aria-label={dict.newFolder}
              className="p-1 text-slate-400 hover:text-amber-400 cursor-pointer"
            >
              <FolderPlus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onCreateRequest(collection.id)}
              title={dict.newRequest}
              aria-label={dict.newRequest}
              className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
            >
              <Plus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onExportCollection(collection.id)}
              title={dict.exportCollection}
              aria-label={dict.exportCollection}
              className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
            >
              <FileOutput className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => onRequestTrashCollection(collection)}
              title={dict.trashCollection}
              aria-label={dict.trashCollection}
              className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {addingFolder && (
        <div className="px-2 pb-1.5 flex items-center gap-1">
          <input
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitNewFolder();
              else if (e.key === "Escape") { setAddingFolder(false); setNewFolderName(""); }
            }}
            placeholder={dict.newFolderPlaceholder}
            autoFocus
            className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-amber-500/60 bg-slate-950 text-slate-100 outline-none"
          />
          <button type="button" onClick={submitNewFolder} className="px-1.5 py-0.5 text-[11px] rounded bg-indigo-500 text-white cursor-pointer">
            {dict.confirm}
          </button>
        </div>
      )}

      {open && (
        <div className="px-1.5 pb-1.5">
          <SidebarFolderNodes
            dict={dict}
            collectionId={collection.id}
            node={tree}
            activeRequestId={activeRequestId}
            collapsedFolders={collapsedFolders}
            onToggleFolder={toggleFolder}
            onSelectRequest={onSelectRequest}
            onDuplicateRequest={onDuplicateRequest}
            onDeleteRequest={onDeleteRequest}
            onRenameRequest={onRenameRequest}
            onCopyCurlRequest={onCopyCurlRequest}
            onReorderRequest={onReorderRequest}
            onMoveRequestToFolder={onMoveRequestToFolder}
            onOpenFolderSettings={onOpenFolderSettings}
          />
        </div>
      )}
    </div>
  );
}
