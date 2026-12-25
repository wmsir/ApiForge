import { CheckCircle2, Circle, MessageSquare, Send, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatTimeLocale, type I18nDict, type Locale } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import type { WorkspaceAssetKind } from "../../types/v028";
import type { EndpointComment, TeamRole } from "../../types/v040";

export interface EndpointCommentsPanelProps {
  dict: I18nDict;
  locale: Locale;
  collectionId: string;
  requestId: string;
  onNotify: (msg: string) => void;
}

const COMMENTS_KIND = "comments" as WorkspaceAssetKind;
const LS_COMMENTS_KEY = "apiforge.endpoint_comments.v1";
const LS_AUTHOR_KEY = "apiforge.comment_author.v1";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function readFallback(): EndpointComment[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const parsed: unknown = JSON.parse(localStorage.getItem(LS_COMMENTS_KEY) || "[]");
    return Array.isArray(parsed) ? (parsed as EndpointComment[]) : [];
  } catch { return []; }
}

function writeFallback(items: EndpointComment[]): void {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(LS_COMMENTS_KEY, JSON.stringify(items)); }
  catch { /* ignore quota */ }
}

function readAuthor(): string {
  try { return (typeof localStorage !== "undefined" && localStorage.getItem(LS_AUTHOR_KEY)) || ""; }
  catch { return ""; }
}

function rolePillCls(role: string): string {
  const r = role.toLowerCase();
  if (r === "admin") return "bg-rose-950 text-rose-300 border-rose-500/40";
  if (r === "editor") return "bg-indigo-950 text-indigo-300 border-indigo-500/40";
  return "bg-slate-800 text-slate-300 border-slate-700";
}

function initials(name: string): string {
  const s = name.trim();
  if (!s) return "?";
  const parts = s.split(/\s+/);
  return parts.length >= 2 ? `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase() : s.slice(0, 2).toUpperCase();
}

export function EndpointCommentsPanel({ dict, locale, collectionId, requestId, onNotify }: EndpointCommentsPanelProps) {
  const [comments, setComments] = useState<EndpointComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [author, setAuthor] = useState<string>(() => readAuthor() || "Reviewer");
  const [role, setRole] = useState<TeamRole>("editor");
  const [body, setBody] = useState("");
  const [hideResolved, setHideResolved] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadComments = useCallback(async () => {
    setLoading(true);
    try {
      let all: EndpointComment[];
      try { all = await listWorkspaceAssets<EndpointComment>(COMMENTS_KIND); }
      catch { all = readFallback(); }
      setComments(
        all
          .filter((c) => c.requestId === requestId && (!collectionId || !c.collectionId || c.collectionId === collectionId))
          .sort((a, b) => a.createdAtMs - b.createdAtMs)
      );
    } finally { setLoading(false); }
  }, [collectionId, requestId]);

  useEffect(() => { void loadComments(); }, [loadComments]);

  const persist = async (item: EndpointComment) => {
    try { await saveWorkspaceAsset<EndpointComment>(COMMENTS_KIND, item.id, item); }
    catch { writeFallback([...readFallback().filter((c) => c.id !== item.id), item]); }
  };

  const handlePost = async () => {
    const cleanBody = body.trim();
    const cleanAuthor = author.trim() || "Reviewer";
    if (!cleanBody || saving) return;
    setSaving(true);
    try {
      try { if (typeof localStorage !== "undefined") localStorage.setItem(LS_AUTHOR_KEY, cleanAuthor); } catch { /* ignore */ }
      const next: EndpointComment = {
        id: `cmt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        collectionId, requestId, author: cleanAuthor, role, body: cleanBody, resolved: false, createdAtMs: Date.now(),
      };
      await persist(next);
      setComments((prev) => [...prev, next]);
      setBody("");
      onNotify(tr(dict, "commentsPostedToast", "Review comment added"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setSaving(false); }
  };

  const handleToggleResolved = async (item: EndpointComment) => {
    const updated: EndpointComment = { ...item, resolved: !item.resolved };
    try {
      await persist(updated);
      setComments((prev) => prev.map((c) => (c.id === item.id ? updated : c)));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleDelete = async (id: string) => {
    try {
      try { await deleteWorkspaceAsset(COMMENTS_KIND, id); }
      catch { writeFallback(readFallback().filter((c) => c.id !== id)); }
      setComments((prev) => prev.filter((c) => c.id !== id));
      onNotify(tr(dict, "commentsDeletedToast", "Comment deleted"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const openCount = useMemo(() => comments.filter((c) => !c.resolved).length, [comments]);
  const visible = useMemo(() => (hideResolved ? comments.filter((c) => !c.resolved) : comments), [comments, hideResolved]);

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/60 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-3.5 h-3.5 text-indigo-400" />
          <span className="font-semibold text-slate-200">{tr(dict, "commentsTitle", "Endpoint Review Comments")}</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-300">{openCount} {tr(dict, "commentsOpen", "open")} / {comments.length}</span>
        </div>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
          <input type="checkbox" checked={hideResolved} onChange={(e) => setHideResolved(e.target.checked)} className="accent-indigo-500" />
          <span>{tr(dict, "commentsHideResolved", "Hide resolved")}</span>
        </label>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {loading ? (
          <div className="py-8 text-center text-slate-500">{dict.loading}</div>
        ) : visible.length === 0 ? (
          <div className="py-8 px-4 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">
            {tr(dict, "commentsEmpty", "No review comments on this endpoint yet. Leave a note for teammates below.")}
          </div>
        ) : visible.map((c) => (
          <div key={c.id} className={`p-2.5 rounded-xl border space-y-1.5 ${c.resolved ? "border-emerald-500/25 bg-emerald-950/20" : "border-slate-800 bg-slate-900/70"}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-full bg-indigo-950 border border-indigo-500/40 text-indigo-300 font-mono text-[10px] font-bold inline-flex items-center justify-center shrink-0">{initials(c.author)}</span>
                <span className="font-semibold text-slate-100 truncate">{c.author}</span>
                <span className={`px-1.5 py-0.5 rounded border font-mono uppercase text-[9px] ${rolePillCls(c.role)}`}>{c.role || "editor"}</span>
                <span className="text-[10px] font-mono text-slate-500">{formatTimeLocale(c.createdAtMs, locale)}</span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" aria-pressed={c.resolved} onClick={() => void handleToggleResolved(c)} className={`px-2 py-0.5 rounded-md border inline-flex items-center gap-1 text-[10px] cursor-pointer ${c.resolved ? "border-emerald-500/40 bg-emerald-950 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400 hover:text-emerald-300"}`}>
                  {c.resolved ? <CheckCircle2 className="w-3 h-3" /> : <Circle className="w-3 h-3" />}
                  <span>{c.resolved ? tr(dict, "commentsResolved", "Resolved") : tr(dict, "commentsResolve", "Resolve")}</span>
                </button>
                <button type="button" onClick={() => void handleDelete(c.id)} aria-label={dict.delete} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            </div>
            <p className={`text-xs leading-relaxed whitespace-pre-wrap break-words pl-8 ${c.resolved ? "text-slate-400 line-through decoration-slate-600" : "text-slate-200"}`}>{c.body}</p>
          </div>
        ))}
      </div>

      <div className="p-2.5 border-t border-slate-800 bg-slate-950/70 flex items-center gap-2 flex-wrap">
        <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder={tr(dict, "commentsAuthorPh", "Author")} aria-label={tr(dict, "commentsAuthorPh", "Author")} className="w-28 px-2 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500" />
        <select value={role} onChange={(e) => setRole(e.target.value as TeamRole)} aria-label={tr(dict, "teamHubRole", "Role")} className="w-24 px-2 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-200">
          <option value="editor" className="bg-slate-900">Editor</option>
          <option value="admin" className="bg-slate-900">Admin</option>
          <option value="viewer" className="bg-slate-900">Viewer</option>
        </select>
        <input value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handlePost(); } }} placeholder={tr(dict, "commentsInputPh", "Add a review comment and press Enter...")} aria-label={tr(dict, "commentsInputPh", "Review comment")} className="flex-1 min-w-44 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500" />
        <button type="button" disabled={saving || !body.trim()} onClick={() => void handlePost()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0">
          <Send className="w-3.5 h-3.5" /><span>{tr(dict, "commentsPostBtn", "Post")}</span>
        </button>
      </div>
    </div>
  );
}
