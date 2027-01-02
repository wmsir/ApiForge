import { Check, ChevronDown, ChevronRight, Copy, Folder, FolderOpen, Pencil, SlidersHorizontal, Terminal, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../i18n";
import type { EndpointStatusTag, HttpRequestSpec } from "../types/api";
import { countTreeRequests, type FolderTreeNode } from "../utils/folderTree";
import { methodBadgeClass } from "../utils/format";

function statusDotClass(tag?: EndpointStatusTag): string {
  if (tag === "completed") return "bg-emerald-400";
  if (tag === "testing") return "bg-amber-400";
  if (tag === "developing") return "bg-sky-400";
  if (tag === "deprecated") return "bg-rose-400";
  return "";
}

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
  onRenameRequest?: (collectionId: string, requestId: string, newName: string) => void;
  onCopyCurlRequest?: (collectionId: string, req: HttpRequestSpec) => void;
  onReorderRequest?: (collectionId: string, fromId: string, toId: string) => void;
  onMoveRequestToFolder?: (collectionId: string, reqId: string, folderPath: string) => void;
  onOpenFolderSettings?: (collectionId: string, folderPath: string) => void;
}

const REQ_DND_MIME = "application/x-apiforge-req";

function parseDragReq(dt: DataTransfer): { collectionId: string; requestId: string } | null {
  try {
    const raw = dt.getData(REQ_DND_MIME) || dt.getData("text/plain");
    const parsed = JSON.parse(raw) as { collectionId?: string; requestId?: string };
    if (parsed?.collectionId && parsed?.requestId) return { collectionId: parsed.collectionId, requestId: parsed.requestId };
  } catch { /* ignore */ }
  return null;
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
  onRenameRequest,
  onCopyCurlRequest,
  onReorderRequest,
  onMoveRequestToFolder,
  onOpenFolderSettings,
}: SidebarFolderNodesProps) {
  const [menu, setMenu] = useState<{ req: HttpRequestSpec; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("click", close);
    window.addEventListener("contextmenu", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("contextmenu", close);
    };
  }, [menu]);

  const commitRename = (reqId: string) => {
    const trimmed = draftName.trim();
    if (trimmed && onRenameRequest) onRenameRequest(collectionId, reqId, trimmed);
    setRenamingId(null);
  };

  return (
    <div className="space-y-0.5">
      {node.folders.map((folder) => {
        const isCollapsed = Boolean(collapsedFolders[folder.id]);
        const total = countTreeRequests(folder);
        return (
          <div key={folder.id} className="space-y-0.5">
            <div className="group/fld flex items-center gap-0.5">
            <button
              type="button"
              aria-expanded={!isCollapsed}
              onClick={() => onToggleFolder(folder.id)}
              onDragOver={(e) => {
                if (!onMoveRequestToFolder) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setDropTargetId(`folder:${folder.id}`);
              }}
              onDragLeave={() => setDropTargetId((cur) => (cur === `folder:${folder.id}` ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                setDropTargetId(null);
                const d = parseDragReq(e.dataTransfer);
                if (d && d.collectionId === collectionId) onMoveRequestToFolder?.(collectionId, d.requestId, folder.id);
              }}
              style={{ paddingInlineStart: `${depth * 10 + 6}px` }}
              className={`flex-1 min-w-0 py-1 pe-1 flex items-center gap-1.5 text-xs text-slate-300 hover:bg-slate-800/60 rounded-md cursor-pointer ${
                dropTargetId === `folder:${folder.id}` ? "ring-1 ring-indigo-400 bg-indigo-950/60" : ""
              }`}
            >
              {isCollapsed ? <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" /> : <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" />}
              {isCollapsed ? <Folder className="w-3.5 h-3.5 text-amber-400/80 shrink-0" /> : <FolderOpen className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
              <span className="truncate flex-1 text-start font-medium">{folder.name}</span>
              <span className="text-[10px] font-mono text-slate-500">{total}</span>
            </button>
            {onOpenFolderSettings && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onOpenFolderSettings(collectionId, folder.id); }}
                title={(dict as Record<string, string>).folderSettingsTitle || "Folder Settings"}
                className="p-1 rounded text-slate-500 hover:text-indigo-400 opacity-0 group-hover/fld:opacity-100 focus-within:opacity-100 cursor-pointer shrink-0"
              >
                <SlidersHorizontal className="w-3 h-3" />
              </button>
            )}
            </div>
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
                onRenameRequest={onRenameRequest}
                onCopyCurlRequest={onCopyCurlRequest}
                onReorderRequest={onReorderRequest}
                onMoveRequestToFolder={onMoveRequestToFolder}
                onOpenFolderSettings={onOpenFolderSettings}
              />
            )}
          </div>
        );
      })}

      {node.requests.map(({ request: req, leafName }) => {
        const active = req.id === activeRequestId;
        const dotCls = statusDotClass(req.statusTag);
        const isRenaming = renamingId === req.id;
        return (
          <div
            key={req.id}
            draggable={Boolean(onReorderRequest || onMoveRequestToFolder) && !isRenaming}
            onDragStart={(e) => {
              const payload = JSON.stringify({ collectionId, requestId: req.id });
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData(REQ_DND_MIME, payload);
              e.dataTransfer.setData("text/plain", payload);
            }}
            onDragOver={(e) => {
              if (!onReorderRequest) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setDropTargetId(`req:${req.id}`);
            }}
            onDragLeave={() => setDropTargetId((cur) => (cur === `req:${req.id}` ? null : cur))}
            onDrop={(e) => {
              e.preventDefault();
              setDropTargetId(null);
              const d = parseDragReq(e.dataTransfer);
              if (d && d.collectionId === collectionId && d.requestId !== req.id) onReorderRequest?.(collectionId, d.requestId, req.id);
            }}
            style={{ paddingInlineStart: `${depth * 10}px` }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ req, x: Math.min(e.clientX, window.innerWidth - 170), y: Math.min(e.clientY, window.innerHeight - 170) });
            }}
            className={`group/row flex items-center gap-1 rounded-md border transition-colors ${
              dropTargetId === `req:${req.id}` ? "border-t-2 border-t-indigo-400" : ""
            } ${
              active
                ? "bg-indigo-950 text-indigo-300 border-indigo-500/40"
                : "text-slate-300 hover:bg-slate-800/70 border-transparent"
            }`}
          >
            {isRenaming ? (
              <div className="flex items-center gap-1 flex-1 px-1.5 py-1">
                <input
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename(req.id);
                    else if (e.key === "Escape") setRenamingId(null);
                  }}
                  onBlur={() => commitRename(req.id)}
                  autoFocus
                  className="flex-1 min-w-0 px-1.5 py-0.5 text-xs rounded border border-indigo-500 bg-slate-950 text-slate-100 outline-none"
                />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commitRename(req.id)}
                  className="p-0.5 text-emerald-400 cursor-pointer"
                >
                  <Check className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onSelectRequest(collectionId, req)}
                  className="flex-1 min-w-0 px-2 py-1.5 flex items-center gap-1.5 text-start text-xs cursor-pointer"
                >
                  <span
                    className={`text-[9px] font-mono font-bold px-1 py-0.5 rounded border shrink-0 leading-none ${methodBadgeClass(req.method)}`}
                  >
                    {req.method}
                  </span>
                  {dotCls && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />}
                  <span className={`truncate ${req.statusTag === "deprecated" ? "line-through opacity-60" : ""}`}>
                    {leafName}
                  </span>
                </button>
                <div className="flex items-center gap-0.5 pe-1 opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDuplicateRequest(collectionId, req); }}
                    title={dict.duplicateRequest}
                    aria-label={dict.duplicateRequest}
                    className="p-1 text-slate-400 hover:text-indigo-400 cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onDeleteRequest(collectionId, req.id); }}
                    title={dict.deleteRequest}
                    aria-label={dict.deleteRequest}
                    className="p-1 text-slate-400 hover:text-rose-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </>
            )}
          </div>
        );
      })}

      {menu && (
        <div
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-44 rounded-lg border border-slate-700 bg-slate-900 shadow-2xl py-1 text-xs"
        >
          <button
            type="button"
            onClick={() => { onDuplicateRequest(collectionId, menu.req); setMenu(null); }}
            className="w-full px-3 py-1.5 text-start text-slate-200 hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.duplicateRequest}</span>
          </button>
          {onCopyCurlRequest && (
            <button
              type="button"
              onClick={() => { onCopyCurlRequest(collectionId, menu.req); setMenu(null); }}
              className="w-full px-3 py-1.5 text-start text-slate-200 hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5 text-emerald-400" />
              <span>{dict.copyCurl}</span>
            </button>
          )}
          {onRenameRequest && (
            <button
              type="button"
              onClick={() => { setDraftName(menu.req.name); setRenamingId(menu.req.id); setMenu(null); }}
              className="w-full px-3 py-1.5 text-start text-slate-200 hover:bg-slate-800 flex items-center gap-2 cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 text-amber-400" />
              <span>{dict.renameRequest}</span>
            </button>
          )}
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            onClick={() => { onDeleteRequest(collectionId, menu.req.id); setMenu(null); }}
            className="w-full px-3 py-1.5 text-start text-rose-400 hover:bg-rose-950/60 flex items-center gap-2 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{dict.deleteRequest}</span>
          </button>
        </div>
      )}
    </div>
  );
}
