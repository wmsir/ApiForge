import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileOutput,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../i18n";
import type { CollectionFile, HttpRequestSpec } from "../types/api";
import { methodBadgeClass } from "../utils/format";

interface SidebarCollectionCardProps {
  dict: I18nDict;
  collection: CollectionFile;
  requests: HttpRequestSpec[];
  open: boolean;
  activeRequestId: string;
  onToggleOpen: () => void;
  onSelectRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onCreateRequest: (collectionId: string) => void;
  onDuplicateRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onDeleteRequest: (collectionId: string, requestId: string) => void;
  onRenameCollection: (collectionId: string, newName: string) => void;
  onOpenCollectionSettings: (collection: CollectionFile) => void;
  onExportCollection: (collectionId: string) => void;
  onRequestTrashCollection: (collection: CollectionFile) => void;
}

export function SidebarCollectionCard({
  dict,
  collection,
  requests,
  open,
  activeRequestId,
  onToggleOpen,
  onSelectRequest,
  onCreateRequest,
  onDuplicateRequest,
  onDeleteRequest,
  onRenameCollection,
  onOpenCollectionSettings,
  onExportCollection,
  onRequestTrashCollection,
}: SidebarCollectionCardProps) {
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(collection.name);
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
      <div className="px-2 py-1.5 flex items-center justify-between gap-1 group">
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

      {open && (
        <div className="px-1.5 pb-1.5 space-y-0.5">
          {requests.map((req) => {
            const active = req.id === activeRequestId;
            return (
              <div
                key={req.id}
                className={`group/row flex items-center gap-1 rounded-md border transition-colors ${
                  active
                    ? "bg-indigo-950 text-indigo-300 border-indigo-500/40"
                    : "text-slate-300 hover:bg-slate-800/70 border-transparent"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectRequest(collection.id, req)}
                  className="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-2 text-start text-xs cursor-pointer"
                >
                  <span
                    className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(req.method)}`}
                  >
                    {req.method}
                  </span>
                  <span className="truncate">{req.name}</span>
                </button>
                <div className="flex items-center gap-0.5 pe-1 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDuplicateRequest(collection.id, req);
                    }}
                    title={dict.duplicateRequest}
                    aria-label={dict.duplicateRequest}
                    className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteRequest(collection.id, req.id);
                    }}
                    title={dict.deleteRequest}
                    aria-label={dict.deleteRequest}
                    className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
