import { ChevronDown, ChevronRight, Copy, Folder, FolderOpen, Trash2 } from "lucide-react";
import type { I18nDict } from "../i18n";
import type { HttpRequestSpec } from "../types/api";
import { countTreeRequests, type FolderTreeNode } from "../utils/folderTree";
import { methodBadgeClass } from "../utils/format";

interface SidebarFolderNodesProps {
  dict: I18nDict;
  collectionId: string;
  node: FolderTreeNode;
  depth?: number;
  activeRequestId: string;
  collapsedFolders: Record<string, boolean>;
  onToggleFolder: (folderId: string) => void;
  onSelectRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onDuplicateRequest: (collectionId: string, req: HttpRequestSpec) => void;
  onDeleteRequest: (collectionId: string, requestId: string) => void;
}

export function SidebarFolderNodes({
  dict,
  collectionId,
  node,
  depth = 0,
  activeRequestId,
  collapsedFolders,
  onToggleFolder,
  onSelectRequest,
  onDuplicateRequest,
  onDeleteRequest,
}: SidebarFolderNodesProps) {
  return (
    <div className="space-y-0.5">
      {node.folders.map((folder) => {
        const isCollapsed = Boolean(collapsedFolders[folder.id]);
        const total = countTreeRequests(folder);
        return (
          <div key={folder.id} className="space-y-0.5">
            <button
              type="button"
              aria-expanded={!isCollapsed}
              onClick={() => onToggleFolder(folder.id)}
              style={{ paddingInlineStart: `${depth * 10 + 6}px` }}
              className="w-full py-1 pe-2 flex items-center gap-1.5 text-xs text-slate-300 hover:bg-slate-800/60 rounded-md cursor-pointer"
            >
              {isCollapsed ? (
                <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" />
              ) : (
                <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" />
              )}
              {isCollapsed ? (
                <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" />
              ) : (
                <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="truncate flex-1 text-start font-medium">{folder.name}</span>
              <span className="text-[10px] font-mono text-slate-500">{total}</span>
            </button>
            {!isCollapsed && (
              <SidebarFolderNodes
                dict={dict}
                collectionId={collectionId}
                node={folder}
                depth={depth + 1}
                activeRequestId={activeRequestId}
                collapsedFolders={collapsedFolders}
                onToggleFolder={onToggleFolder}
                onSelectRequest={onSelectRequest}
                onDuplicateRequest={onDuplicateRequest}
                onDeleteRequest={onDeleteRequest}
              />
            )}
          </div>
        );
      })}

      {node.requests.map(({ request: req, leafName }) => {
        const active = req.id === activeRequestId;
        return (
          <div
            key={req.id}
            style={{ paddingInlineStart: `${depth * 10}px` }}
            className={`group/row flex items-center gap-1 rounded-md border transition-colors ${
              active
                ? "bg-indigo-950 text-indigo-300 border-indigo-500/40"
                : "text-slate-300 hover:bg-slate-800/70 border-transparent"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectRequest(collectionId, req)}
              className="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-2 text-start text-xs cursor-pointer"
            >
              <span
                className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(req.method)}`}
              >
                {req.method}
              </span>
              <span className="truncate">{leafName}</span>
            </button>
            <div className="flex items-center gap-0.5 pe-1 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDuplicateRequest(collectionId, req);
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
                  onDeleteRequest(collectionId, req.id);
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
  );
}
