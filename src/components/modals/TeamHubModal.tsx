import {
  ArrowDownToLine, ArrowUpFromLine, Check, Copy, KeyRound, Loader2, Play, Plus,
  RefreshCw, Server, Shield, Square, Trash2, Users, X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  teamHubIssueToken, teamHubPull, teamHubPush, teamHubRevokeToken,
  teamHubStart, teamHubStatus, teamHubStop,
} from "../../services/v040Bridge";
import type { CollectionFile, MockRule } from "../../types/api";
import type { TeamHubStatus, TeamHubSyncResult, TeamRole } from "../../types/v040";
import { generateInteractiveHtmlDoc } from "../../utils/htmlDocExport";

export interface TeamHubModalProps {
  dict: I18nDict;
  collections: CollectionFile[];
  mockRules: MockRule[];
  onCollectionsSynced: (cols: CollectionFile[]) => Promise<void>;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const INP = "w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function roleBadgeCls(role: string): string {
  const r = role.toLowerCase();
  if (r === "admin") return "bg-rose-950 text-rose-300 border-rose-500/40";
  if (r === "editor") return "bg-emerald-950 text-emerald-300 border-emerald-500/40";
  return "bg-slate-800 text-slate-300 border-slate-600/50";
}

function isCollectionFile(item: unknown): item is CollectionFile {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const rec = item as Record<string, unknown>;
  return typeof rec.id === "string" && typeof rec.name === "string" && Array.isArray(rec.requests);
}

function mergeCollections(local: CollectionFile[], remote: CollectionFile[]): CollectionFile[] {
  const map = new Map<string, CollectionFile>(local.map((c) => [c.id, c]));
  for (const c of remote) map.set(c.id, c);
  return Array.from(map.values());
}

const maskToken = (tok: string): string => (tok.length <= 14 ? tok : `${tok.slice(0, 10)}…${tok.slice(-4)}`);

export function TeamHubModal({ dict, collections, mockRules, onCollectionsSynced, onNotify, onClose }: TeamHubModalProps) {
  const titleId = useId();
  const [tab, setTab] = useState<"host" | "connect">("host");
  const [status, setStatus] = useState<TeamHubStatus | null>(null);
  const [port, setPort] = useState(18880);
  const [colId, setColId] = useState<string>(() => collections[0]?.id ?? "");
  const [tokLabel, setTokLabel] = useState("");
  const [tokRole, setTokRole] = useState<TeamRole>("editor");
  const [remoteUrl, setRemoteUrl] = useState("http://127.0.0.1:18880");
  const [remoteToken, setRemoteToken] = useState("");
  const [syncRes, setSyncRes] = useState<TeamHubSyncResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshStatus = useCallback(async () => {
    setBusy("status");
    try {
      const next = await teamHubStatus();
      setStatus(next);
      if (next.running && next.port > 0) setPort(next.port);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  }, []);

  useEffect(() => { void refreshStatus(); }, [refreshStatus]);
  useEffect(() => { if (!colId && collections[0]?.id) setColId(collections[0].id); }, [collections, colId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (timerRef.current) clearTimeout(timerRef.current); };
  }, [onClose]);

  const activeCol = useMemo(() => collections.find((c) => c.id === colId) ?? collections[0] ?? null, [collections, colId]);

  const handleCopy = (key: string, text: string) => {
    void copyTextToClipboard(text).then(() => {
      setCopiedKey(key);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedKey(null), 1500);
      onNotify(dict.copied);
    }).catch((err) => onNotify(extractErrorMessage(err)));
  };

  const handleToggleServer = async () => {
    if (busy) return;
    setBusy("toggle");
    setErrMsg(null);
    try {
      if (status?.running) {
        setStatus(await teamHubStop());
        onNotify(tr(dict, "teamHubStoppedToast", "Team Hub server stopped"));
      } else {
        const safePort = Number.isFinite(port) && port >= 1024 ? Math.min(65535, Math.floor(port)) : 18880;
        const title = activeCol?.name || "ApiForge Team Hub";
        const docsHtml = activeCol ? generateInteractiveHtmlDoc(activeCol, [], true) : `<!doctype html><html><body><h1>${title}</h1></body></html>`;
        setStatus(await teamHubStart(safePort, title, docsHtml, mockRules));
        onNotify(tr(dict, "teamHubStartedToast", "Team Hub server started"));
      }
    } catch (err) { const m = extractErrorMessage(err); setErrMsg(m); onNotify(m); }
    finally { setBusy(null); }
  };

  const handleIssueToken = async () => {
    if (busy) return;
    setBusy("issue");
    setErrMsg(null);
    try {
      await teamHubIssueToken(tokLabel.trim() || `${tokRole}-${(status?.tokens.length ?? 0) + 1}`, tokRole);
      setTokLabel("");
      setStatus(await teamHubStatus());
      onNotify(tr(dict, "teamHubTokenIssued", "Role token issued"));
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleRevoke = async (tokenId: string) => {
    if (busy) return;
    setBusy("revoke");
    setErrMsg(null);
    try {
      await teamHubRevokeToken(tokenId);
      setStatus(await teamHubStatus());
      onNotify(tr(dict, "teamHubTokenRevoked", "Role token revoked"));
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleSync = async (mode: "pull" | "push") => {
    if (busy || !remoteUrl.trim() || !remoteToken.trim() || (mode === "push" && !activeCol)) return;
    setBusy(mode);
    setErrMsg(null);
    try {
      const res = mode === "pull"
        ? await teamHubPull({ hubUrl: remoteUrl.trim(), token: remoteToken.trim() })
        : await teamHubPush({ hubUrl: remoteUrl.trim(), token: remoteToken.trim(), collectionJson: JSON.stringify(activeCol) });
      setSyncRes(res);
      if (!res.ok) { const m = res.error || res.summary || tr(dict, "teamHubSyncFailed", "Sync failed"); setErrMsg(m); onNotify(m); return; }
      if (mode === "pull") {
        const incoming = res.collections.filter(isCollectionFile);
        if (incoming.length > 0) await onCollectionsSynced(mergeCollections(collections, incoming));
      }
      onNotify(res.summary || (mode === "pull" ? tr(dict, "teamHubPulled", "Workspace pulled") : tr(dict, "teamHubPushed", "Collection pushed")));
    } catch (err) { const m = extractErrorMessage(err); setErrMsg(m); onNotify(m); }
    finally { setBusy(null); }
  };

  const baseUrl = (status?.url || status?.localUrl || `http://127.0.0.1:${status?.port || port}`).replace(/\/+$/, "");
  const endpoints = [
    { key: "docs", label: tr(dict, "teamHubDocsUrl", "Docs"), value: `${baseUrl}/` },
    { key: "mock", label: tr(dict, "teamHubMockUrl", "Mock Gateway"), value: `${baseUrl}/mock/*` },
    { key: "sync", label: tr(dict, "teamHubSyncUrl", "Sync API"), value: `${baseUrl}/api/workspace` },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[86vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">{tr(dict, "teamHubTitle", "LAN Team Hub & Workspace Sync")}</h3>
            {status?.running && <span className="px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/40 text-emerald-300 font-mono text-[10px]">LIVE :{status.port}</span>}
          </div>
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={busy !== null} onClick={() => void refreshStatus()} aria-label={tr(dict, "gitRefresh", "Refresh")} className="p-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 cursor-pointer"><RefreshCw className={`w-3.5 h-3.5 ${busy === "status" ? "animate-spin" : ""}`} /></button>
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div className="px-4 pt-2.5 border-b border-slate-800 bg-slate-950/50 flex items-center gap-1.5" role="tablist">
          {([{ id: "host" as const, label: tr(dict, "teamHubTabHost", "Host Server"), icon: Server }, { id: "connect" as const, label: tr(dict, "teamHubTabConnect", "Connect Teammate"), icon: Shield }]).map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`px-3 py-1.5 rounded-t-md border-b-2 inline-flex items-center gap-1.5 font-semibold cursor-pointer ${tab === t.id ? "border-indigo-500 text-indigo-300 bg-slate-900" : "border-transparent text-slate-400 hover:text-slate-200"}`}>
                <Icon className="w-3.5 h-3.5" /><span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {errMsg && <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === "host" ? (
            <>
              <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                  <label className="sm:col-span-3 space-y-1">
                    <span className="block text-[11px] text-slate-400">{tr(dict, "teamHubPort", "Hub Port")}</span>
                    <input type="number" min={1024} max={65535} disabled={Boolean(status?.running)} value={port} onChange={(e) => setPort(Number(e.target.value) || 18880)} className={`${INP} font-mono`} />
                  </label>
                  <label className="sm:col-span-6 space-y-1">
                    <span className="block text-[11px] text-slate-400">{tr(dict, "teamHubDocsCol", "Hosted Live Docs Collection")}</span>
                    <select value={colId} disabled={Boolean(status?.running) || collections.length === 0} onChange={(e) => setColId(e.target.value)} className={INP}>
                      {collections.length === 0 ? <option value="">{tr(dict, "teamHubNoCol", "No collections")}</option> : collections.map((c) => <option key={c.id} value={c.id} className="bg-slate-900">{c.name} ({c.requests.length})</option>)}
                    </select>
                  </label>
                  <div className="sm:col-span-3">
                    <button type="button" disabled={busy !== null} onClick={() => void handleToggleServer()} className={`w-full px-3 py-1.5 rounded-md font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer ${status?.running ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"}`}>
                      {busy === "toggle" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : status?.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{status?.running ? tr(dict, "teamHubStopBtn", "Stop Hub") : tr(dict, "teamHubStartBtn", "Start Hub")}</span>
                    </button>
                  </div>
                </div>
                {status?.running && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-800">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>{tr(dict, "teamHubEndpoints", "Live LAN Endpoints")}</span>
                      <span className="font-mono text-indigo-300">{status.syncHits} hits · {status.mockRulesCount} mocks</span>
                    </div>
                    {endpoints.map((ep) => (
                      <div key={ep.key} className="px-2.5 py-1.5 rounded-lg border border-slate-800 bg-slate-900 flex items-center justify-between gap-2 font-mono text-[11px]">
                        <div className="flex items-center gap-2 min-w-0"><span className="text-slate-400 shrink-0">{ep.label}:</span><span className="text-emerald-300 truncate">{ep.value}</span></div>
                        <button type="button" onClick={() => handleCopy(ep.key, ep.value)} aria-label={`${dict.copyCode} ${ep.label}`} className="p-1 text-slate-400 hover:text-indigo-300 shrink-0 cursor-pointer">
                          {copiedKey === ep.key ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-3">
                <div className="flex items-center gap-2 font-semibold text-slate-200">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                  <span>{tr(dict, "teamHubRbacTitle", "RBAC Role Tokens")}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 font-mono text-[10px] text-slate-300">{status?.tokens.length ?? 0}</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <select value={tokRole} onChange={(e) => setTokRole(e.target.value as TeamRole)} aria-label={tr(dict, "teamHubRole", "Role")} className="w-28 px-2 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-100">
                    <option value="admin" className="bg-slate-900">Admin</option>
                    <option value="editor" className="bg-slate-900">Editor</option>
                    <option value="viewer" className="bg-slate-900">Viewer</option>
                  </select>
                  <input value={tokLabel} onChange={(e) => setTokLabel(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleIssueToken(); } }} placeholder={tr(dict, "teamHubTokenLabelPh", "Teammate or CI label...")} aria-label={tr(dict, "teamHubTokenLabelPh", "Token label")} className="flex-1 min-w-40 px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
                  <button type="button" disabled={busy !== null} onClick={() => void handleIssueToken()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"><Plus className="w-3.5 h-3.5" /><span>{tr(dict, "teamHubIssueBtn", "Issue Token")}</span></button>
                </div>
                {(status?.tokens.length ?? 0) === 0 ? (
                  <div className="py-4 text-center text-slate-500">{tr(dict, "teamHubNoTokens", "Start the hub or issue a role token to share access.")}</div>
                ) : (
                  <div className="rounded-lg border border-slate-800 overflow-x-auto">
                    <table className="w-full text-[11px] border-collapse">
                      <thead><tr className="bg-slate-900/90 text-slate-400 border-b border-slate-800 text-left">
                        <th className="px-2.5 py-1.5 font-medium">{tr(dict, "teamHubLabelCol", "Label")}</th>
                        <th className="px-2.5 py-1.5 font-medium">{tr(dict, "teamHubRole", "Role")}</th>
                        <th className="px-2.5 py-1.5 font-medium">{tr(dict, "teamHubTokenCol", "Token")}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{tr(dict, "teamHubActionsCol", "Actions")}</th>
                      </tr></thead>
                      <tbody>
                        {(status?.tokens ?? []).map((tok) => (
                          <tr key={tok.id} className="border-b last:border-b-0 border-slate-800/70 bg-slate-950/60">
                            <td className="px-2.5 py-1.5 text-slate-200 font-medium">{tok.label}</td>
                            <td className="px-2.5 py-1.5"><span className={`px-1.5 py-0.5 rounded border font-mono uppercase text-[10px] ${roleBadgeCls(tok.role)}`}>{tok.role}</span></td>
                            <td className="px-2.5 py-1.5 font-mono text-indigo-300">{maskToken(tok.token)}</td>
                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                              <button type="button" onClick={() => handleCopy(`tok-${tok.id}`, tok.token)} aria-label={dict.copyCode} className="p-1 text-slate-400 hover:text-indigo-300 cursor-pointer">{copiedKey === `tok-${tok.id}` ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}</button>
                              <button type="button" disabled={busy !== null} onClick={() => void handleRevoke(tok.id)} aria-label={tr(dict, "teamHubRevoke", "Revoke")} className="p-1 text-slate-400 hover:text-rose-400 disabled:opacity-40 cursor-pointer ml-1"><Trash2 className="w-3.5 h-3.5" /></button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="p-4 rounded-xl border border-slate-800 bg-slate-950/60 space-y-3">
              <label className="block space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "teamHubRemoteUrl", "Remote Hub URL")}</span><input value={remoteUrl} onChange={(e) => setRemoteUrl(e.target.value)} placeholder="http://192.168.1.20:18880" className={`${INP} font-mono`} /></label>
              <label className="block space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "teamHubBearerToken", "Bearer Role Token")}</span><input type="password" value={remoteToken} onChange={(e) => setRemoteToken(e.target.value)} placeholder="afhub_..." className={`${INP} font-mono`} /></label>
              <label className="block space-y-1"><span className="block text-[11px] text-slate-400">{tr(dict, "teamHubPushCol", "Collection to Push")}</span><select value={colId} disabled={collections.length === 0} onChange={(e) => setColId(e.target.value)} className={INP}>{collections.map((c) => <option key={c.id} value={c.id} className="bg-slate-900">{c.name} ({c.requests.length})</option>)}</select></label>
              <div className="flex items-center gap-2 pt-1 flex-wrap">
                <button type="button" disabled={busy !== null || !remoteUrl.trim() || !remoteToken.trim()} onClick={() => void handleSync("pull")} className="px-3.5 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">{busy === "pull" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowDownToLine className="w-3.5 h-3.5" />}<span>{tr(dict, "teamHubPullBtn", "Pull Workspace")}</span></button>
                <button type="button" disabled={busy !== null || !remoteUrl.trim() || !remoteToken.trim() || !activeCol} onClick={() => void handleSync("push")} className="px-3.5 py-2 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">{busy === "push" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpFromLine className="w-3.5 h-3.5" />}<span>{tr(dict, "teamHubPushBtn", "Push Active Collection")}</span></button>
              </div>
              {syncRes && (
                <div className={`p-3 rounded-lg border space-y-1.5 ${syncRes.ok ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200" : "border-rose-500/40 bg-rose-950/50 text-rose-200"}`}>
                  <div className="flex items-center gap-2 flex-wrap"><span className={`px-1.5 py-0.5 rounded border font-mono uppercase text-[10px] ${roleBadgeCls(syncRes.role || "viewer")}`}>{syncRes.role || "unknown"}</span><span className="font-semibold">{syncRes.summary}</span></div>
                  <div className="text-[11px] font-mono text-slate-300">{syncRes.collections.length} collections · {syncRes.comments.length} comments</div>
                  {syncRes.error && <div className="text-[11px] font-mono text-rose-300 break-all">{syncRes.error}</div>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
