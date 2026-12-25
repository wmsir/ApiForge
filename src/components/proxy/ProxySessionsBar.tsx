import { Archive, Check, ChevronDown, FolderOpen, Radio, RotateCcw, Save, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, proxyListEntries } from "../../services/tauriBridge";
import { deleteWorkspaceAsset, listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import type { ProxyTrafficEntry } from "../../types/api";
import type { SavedProxySession } from "../../types/v028";

export interface ProxySessionsBarProps {
  dict: I18nDict;
  currentEntries: ProxyTrafficEntry[];
  activeSessionName: string | null;
  onLoadSession: (entries: ProxyTrafficEntry[], name: string | null) => void;
  onNotify: (msg: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

function formatSessionTime(ts: number): string {
  try {
    return new Date(ts).toLocaleString(undefined, { month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function ProxySessionsBar({
  dict,
  currentEntries,
  activeSessionName,
  onLoadSession,
  onNotify,
}: ProxySessionsBarProps) {
  const [sessions, setSessions] = useState<SavedProxySession[]>([]);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [sessionName, setSessionName] = useState("");
  const [busy, setBusy] = useState(false);
  const liveSnapshotRef = useRef<ProxyTrafficEntry[]>([]);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeSessionName === null) liveSnapshotRef.current = currentEntries;
  }, [activeSessionName, currentEntries]);

  const refreshSessions = useCallback(async () => {
    try {
      const loaded = await listWorkspaceAssets<SavedProxySession>("proxy_sessions");
      setSessions([...loaded].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)));
    } catch { /* ignore initial list failure */ }
  }, []);

  useEffect(() => { void refreshSessions(); }, [refreshSessions]);

  useEffect(() => {
    if (!dropdownOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) setDropdownOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setDropdownOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [dropdownOpen]);

  const handleSaveSession = async () => {
    const cleanName = sessionName.trim();
    if (!cleanName || busy) return;
    setBusy(true);
    try {
      const id = `session-${Date.now().toString(36)}`;
      const payload: SavedProxySession = {
        id, name: cleanName, createdAt: Date.now(), entryCount: currentEntries.length, entries: currentEntries,
      };
      await saveWorkspaceAsset<SavedProxySession>("proxy_sessions", id, payload);
      setSavingPrompt(false);
      setSessionName("");
      await refreshSessions();
      onNotify(`${tr(dict, "proxySessionSavedToast", "Capture session saved")}: ${cleanName}`);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSession = async (session: SavedProxySession) => {
    try {
      await deleteWorkspaceAsset("proxy_sessions", session.id);
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      onNotify(`${tr(dict, "proxySessionDeletedToast", "Capture session deleted")}: ${session.name}`);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleBackToLive = async () => {
    try {
      const live = await proxyListEntries();
      onLoadSession(live.length > 0 ? live : liveSnapshotRef.current, null);
    } catch {
      onLoadSession(liveSnapshotRef.current, null);
    }
  };

  return (
    <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-900/50 flex items-center justify-between gap-2 flex-wrap text-xs">
      <div className="flex items-center gap-2 flex-wrap">
        {activeSessionName === null ? (
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-950/70 text-emerald-300 font-medium">
            <Radio className="w-3 h-3 text-emerald-400" />
            <span>{tr(dict, "proxySessionLive", "Live Capture")}</span>
            <span className="font-mono text-[10px] opacity-80">({currentEntries.length})</span>
          </span>
        ) : (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-indigo-500/40 bg-indigo-950 text-indigo-300 font-medium">
              <Archive className="w-3 h-3" />
              <span>{tr(dict, "proxySessionViewing", "Session")}: {activeSessionName}</span>
              <span className="font-mono text-[10px] opacity-80">({currentEntries.length})</span>
            </span>
            <button type="button" onClick={() => void handleBackToLive()} className="px-2 py-0.5 rounded-md border border-emerald-500/40 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-500 hover:text-white inline-flex items-center gap-1 cursor-pointer">
              <RotateCcw className="w-3 h-3" /><span>{tr(dict, "proxySessionBackToLive", "Back to Live")}</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {savingPrompt ? (
          <div className="flex items-center gap-1">
            <input
              value={sessionName}
              onChange={(e) => setSessionName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void handleSaveSession(); if (e.key === "Escape") setSavingPrompt(false); }}
              placeholder={tr(dict, "proxySessionNamePlaceholder", "Session name...")}
              aria-label={tr(dict, "proxySessionNamePlaceholder", "Session name")}
              autoFocus
              className="w-40 h-7 px-2 rounded border border-indigo-500 bg-slate-950 text-slate-100 outline-none"
            />
            <button type="button" disabled={busy || !sessionName.trim()} aria-label={dict.save} onClick={() => void handleSaveSession()} className="h-7 px-2 rounded bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white inline-flex items-center cursor-pointer">
              <Check className="w-3.5 h-3.5" />
            </button>
            <button type="button" aria-label={dict.cancel} onClick={() => setSavingPrompt(false)} className="h-7 px-1.5 rounded border border-slate-700 text-slate-400 hover:text-slate-100 cursor-pointer">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={currentEntries.length === 0}
            onClick={() => { setSessionName(`Session ${new Date().toTimeString().slice(0, 5)}`); setSavingPrompt(true); setDropdownOpen(false); }}
            className="h-7 px-2.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3 h-3 text-indigo-400" /><span>{tr(dict, "proxySessionSave", "Save Session")}</span>
          </button>
        )}

        <div ref={popoverRef} className="relative">
          <button
            type="button"
            aria-expanded={dropdownOpen}
            aria-label={tr(dict, "proxySessionSavedList", "Saved Sessions")}
            onClick={() => { const next = !dropdownOpen; setDropdownOpen(next); if (next) void refreshSessions(); }}
            className="h-7 px-2.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <FolderOpen className="w-3 h-3 text-indigo-400" />
            <span>{tr(dict, "proxySessionSavedList", "Saved Sessions")}</span>
            <span className="px-1 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">{sessions.length}</span>
            <ChevronDown className="w-3 h-3 text-slate-400" />
          </button>

          {dropdownOpen && (
            <div className="absolute right-0 mt-1.5 z-30 w-80 max-h-72 overflow-y-auto rounded-lg border border-slate-700 bg-slate-900 shadow-2xl p-2 space-y-1.5">
              {sessions.length === 0 ? (
                <div className="p-4 text-center text-slate-500 text-[11px]">{tr(dict, "proxySessionEmpty", "No saved capture sessions yet.")}</div>
              ) : sessions.map((s) => (
                <div key={s.id} className="p-2 rounded-md border border-slate-800 bg-slate-950/80 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-100 truncate">{s.name}</div>
                    <div className="text-[10px] font-mono text-slate-400 flex items-center gap-2">
                      <span>{s.entryCount} {tr(dict, "proxySessionEntries", "entries")}</span>
                      <span>{formatSessionTime(s.createdAt)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button type="button" onClick={() => { onLoadSession(s.entries, s.name); setDropdownOpen(false); }} className="px-2 py-1 rounded bg-indigo-500 hover:bg-indigo-600 text-white text-[11px] font-medium cursor-pointer">
                      {tr(dict, "proxySessionLoad", "Load")}
                    </button>
                    <button type="button" aria-label={tr(dict, "proxySessionDelete", "Delete session")} onClick={() => void handleDeleteSession(s)} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
