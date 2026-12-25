import {
  ArrowDownToLine, ArrowUpFromLine, FileDiff, GitBranch, GitCommitHorizontal,
  Loader2, RefreshCw, X,
} from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import {
  gitWorkspaceCommit, gitWorkspaceDiff, gitWorkspaceStatus, gitWorkspaceSync,
} from "../../services/v029Bridge";
import { gitWorkspaceBranches, gitWorkspaceResolve } from "../../services/v030Bridge";
import type { GitFileChange, GitStatusSummary } from "../../types/v029";
import type { GitBranchInfo } from "../../types/v030";
import { GitBranchesPanel } from "./GitBranchesPanel";

export interface GitSyncModalProps {
  dict: I18nDict;
  onRefreshWorkspace: () => Promise<void>;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

function statusBadgeCls(status: string): string {
  const code = status.trim().charAt(0).toUpperCase();
  if (code === "A") return "bg-emerald-950 text-emerald-400 border-emerald-500/40";
  if (code === "D") return "bg-rose-950 text-rose-400 border-rose-500/40";
  if (code === "M" || code === "R") return "bg-amber-950 text-amber-400 border-amber-500/40";
  return "bg-slate-800 text-sky-400 border-sky-500/40";
}

function diffLineCls(line: string): string {
  if (line.startsWith("@@")) return "text-indigo-400 bg-indigo-950/50 font-semibold";
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")) return "text-slate-400 font-semibold";
  if (line.startsWith("+")) return "text-emerald-400 bg-emerald-950/40";
  if (line.startsWith("-")) return "text-rose-400 bg-rose-950/40";
  return "text-slate-300";
}

export function GitSyncModal({ dict, onRefreshWorkspace, onNotify, onClose }: GitSyncModalProps) {
  const titleId = useId();
  const [status, setStatus] = useState<GitStatusSummary | null>(null);
  const [branchInfo, setBranchInfo] = useState<GitBranchInfo | null>(null);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [commitMsg, setCommitMsg] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const loadDiff = useCallback(async (filePath: string | null) => {
    setSelectedFile(filePath);
    setDiffLoading(true);
    try {
      setDiffText(await gitWorkspaceDiff(filePath ?? undefined));
    } catch (err) {
      setDiffText("");
      setErrMsg(extractErrorMessage(err));
    } finally {
      setDiffLoading(false);
    }
  }, []);

  const refreshStatus = useCallback(async (keepFile?: string | null) => {
    setBusyAction("refresh");
    setErrMsg(null);
    try {
      const next = await gitWorkspaceStatus();
      setStatus(next);
      if (next.isRepo) {
        setBranchInfo(await gitWorkspaceBranches().catch(() => null));
      } else {
        setBranchInfo(null);
      }
      if (next.isRepo && next.changes.length > 0) {
        const target = keepFile && next.changes.some((c) => c.path === keepFile) ? keepFile : next.changes[0]?.path ?? null;
        await loadDiff(target);
      } else {
        setSelectedFile(null);
        setDiffText("");
      }
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  }, [loadDiff]);

  useEffect(() => { void refreshStatus(null); }, [refreshStatus]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const runSync = async (action: "init" | "pull" | "push") => {
    if (busyAction) return;
    setBusyAction(action);
    setErrMsg(null);
    try {
      const out = await gitWorkspaceSync(action);
      if (action === "pull") await onRefreshWorkspace();
      onNotify(out || tr(dict, "gitSyncDone", "Git sync completed"));
      await refreshStatus(selectedFile);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
      setBusyAction(null);
    }
  };

  const handleCommit = async () => {
    const message = commitMsg.trim();
    if (!message || busyAction) return;
    setBusyAction("commit");
    setErrMsg(null);
    try {
      const out = await gitWorkspaceCommit(message);
      setCommitMsg("");
      onNotify(out || tr(dict, "gitCommitDone", "Changes committed"));
      await refreshStatus(null);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
      setBusyAction(null);
    }
  };

  const toggleStageFile = async (file: GitFileChange) => {
    if (busyAction) return;
    setBusyAction("stage");
    try {
      await gitWorkspaceResolve(file.staged ? "unstage" : "stage", file.path);
      await refreshStatus(file.path);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const busy = busyAction !== null;
  const changes: GitFileChange[] = status?.changes ?? [];
  const diffLines = diffText ? diffText.split(/\r?\n/) : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-4xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[86vh] text-xs">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <GitBranch className="w-4 h-4 text-indigo-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">{tr(dict, "gitSyncTitle", "Local Git Sync")}</h3>
            {status?.isRepo && (
              <>
                <span className="px-2 py-0.5 rounded-md border border-indigo-500/40 bg-indigo-950/60 font-mono text-[11px] text-indigo-300">{status.branch || "HEAD"}</span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-400 border border-emerald-500/30 font-mono text-[10px]">↑ {status.ahead}</span>
                <span className="px-1.5 py-0.5 rounded bg-amber-950 text-amber-400 border border-amber-500/30 font-mono text-[10px]">↓ {status.behind}</span>
                {status.remotes[0] && <span className="text-[11px] font-mono text-slate-400 truncate max-w-40">{status.remotes[0]}</span>}
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {status?.isRepo && (
              <>
                <button type="button" disabled={busy} onClick={() => void refreshStatus(selectedFile)} aria-label={tr(dict, "gitRefresh", "Refresh")} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                  <RefreshCw className={`w-3.5 h-3.5 ${busyAction === "refresh" ? "animate-spin" : ""}`} /><span>{tr(dict, "gitRefresh", "Refresh")}</span>
                </button>
                <button type="button" disabled={busy} onClick={() => void runSync("pull")} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                  {busyAction === "pull" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowDownToLine className="w-3.5 h-3.5 text-emerald-400" />}<span>{tr(dict, "gitPull", "Pull")}</span>
                </button>
                <button type="button" disabled={busy} onClick={() => void runSync("push")} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                  {busyAction === "push" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpFromLine className="w-3.5 h-3.5 text-indigo-400" />}<span>{tr(dict, "gitPush", "Push")}</span>
                </button>
              </>
            )}
            <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
          </div>
        </div>

        {errMsg && <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}

        {!status ? (
          <div className="flex-1 flex items-center justify-center p-12 text-slate-400 gap-2"><Loader2 className="w-4 h-4 animate-spin text-indigo-400" /><span>{dict.loading}</span></div>
        ) : !status.isRepo ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-3">
            <GitBranch className="w-9 h-9 text-indigo-400" />
            <div className="text-sm font-semibold text-slate-100">{tr(dict, "gitNotRepoTitle", "Workspace is not a Git repository yet")}</div>
            <p className="max-w-md text-slate-400 leading-relaxed">{tr(dict, "gitNotRepoHint", "Initialize a local Git repository in your YAML workspace folder to track diffs, commit changes, and sync with your team.")}</p>
            <button type="button" disabled={busy} onClick={() => void runSync("init")} className="px-4 py-2 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              {busyAction === "init" ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitBranch className="w-4 h-4" />}
              <span>{tr(dict, "gitInitRepoBtn", "Initialize Git Repo")}</span>
            </button>
          </div>
        ) : (
          <>
            <GitBranchesPanel
              dict={dict}
              branchInfo={branchInfo}
              busy={busy}
              onRefreshAll={() => refreshStatus(selectedFile)}
              onRefreshWorkspace={onRefreshWorkspace}
              onNotify={onNotify}
            />
            <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-12 divide-y md:divide-y-0 md:divide-x divide-slate-800 overflow-hidden">
              <div className="md:col-span-5 flex flex-col min-h-0">
                <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/50 flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-200">{tr(dict, "gitChangedFiles", "Changed Files")} ({changes.length})</span>
                  {changes.length > 0 && (
                    <button type="button" onClick={() => void loadDiff(null)} className={`text-[11px] cursor-pointer ${selectedFile === null ? "text-indigo-400 font-semibold" : "text-slate-400 hover:text-indigo-400"}`}>{tr(dict, "gitAllDiff", "All Diff")}</button>
                  )}
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-1">
                  {changes.length === 0 ? (
                    <div className="p-6 text-center text-slate-500">{tr(dict, "gitWorkingClean", "Working tree is clean — no uncommitted changes.")}</div>
                  ) : changes.map((file) => (
                    <div key={`${file.status}-${file.path}`} className={`w-full px-2 py-1 rounded-md border flex items-center gap-1.5 ${selectedFile === file.path ? "border-indigo-500/60 bg-indigo-950/50 text-slate-100" : "border-transparent hover:border-slate-800 hover:bg-slate-950/60 text-slate-300"}`}>
                      <button type="button" onClick={() => void loadDiff(file.path)} className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer">
                        <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] font-bold shrink-0 ${statusBadgeCls(file.status)}`}>{file.status.trim() || "?"}</span>
                        <span className="font-mono text-[11px] truncate flex-1">{file.path}</span>
                      </button>
                      <button type="button" disabled={busy} onClick={() => void toggleStageFile(file)} title={file.staged ? tr(dict, "gitUnstage", "Unstage") : tr(dict, "gitStage", "Stage")} className={`px-1.5 py-0.5 rounded border font-mono text-[10px] shrink-0 cursor-pointer ${file.staged ? "border-emerald-500/40 bg-emerald-950 text-emerald-400" : "border-slate-700 bg-slate-900 text-slate-400 hover:text-indigo-300"}`}>
                        {file.staged ? "✓" : "+"}
                      </button>
                    </div>
                  ))}
                </div>
                {status.recentCommits.length > 0 && (
                  <div className="px-3 py-2 border-t border-slate-800 bg-slate-950/40 space-y-1">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{tr(dict, "gitRecentCommits", "Recent Commits")}</div>
                    {status.recentCommits.slice(0, 3).map((line, idx) => <div key={idx} className="font-mono text-[10px] text-slate-400 truncate">{line}</div>)}
                  </div>
                )}
              </div>

              <div className="md:col-span-7 flex flex-col min-h-0 bg-slate-950">
                <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-mono text-slate-200 truncate"><FileDiff className="w-3.5 h-3.5 text-indigo-400 shrink-0" /><span className="truncate">{selectedFile ?? tr(dict, "gitAllDiff", "All Diff")}</span></span>
                  {diffLines.length > 0 && <span className="font-mono text-slate-500 shrink-0">{diffLines.length} lines</span>}
                </div>
                <div className="flex-1 overflow-auto p-2 font-mono text-[11px] leading-relaxed">
                  {diffLoading ? (
                    <div className="p-6 text-center text-slate-500 inline-flex items-center gap-1.5 w-full justify-center"><Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" /><span>{dict.loading}</span></div>
                  ) : diffLines.length === 0 ? (
                    <div className="p-6 text-center text-slate-500">{tr(dict, "gitNoDiff", "Select a changed file to inspect its unified diff.")}</div>
                  ) : diffLines.map((line, idx) => <div key={idx} className={`px-2 whitespace-pre-wrap break-all ${diffLineCls(line)}`}>{line || " "}</div>)}
                </div>
              </div>
            </div>

            <div className="px-4 py-3 border-t border-slate-800 bg-slate-900 flex items-center gap-2 flex-wrap">
              <input value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleCommit(); } }} placeholder={tr(dict, "gitCommitPlaceholder", "Commit message (stages and commits workspace changes)...")} aria-label={tr(dict, "gitCommitPlaceholder", "Commit message")} className="flex-1 min-w-48 px-3 py-1.5 font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
              <button type="button" disabled={busy || !commitMsg.trim() || changes.length === 0} onClick={() => void handleCommit()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer">
                {busyAction === "commit" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <GitCommitHorizontal className="w-3.5 h-3.5" />}
                <span>{tr(dict, "gitCommitBtn", "Commit")}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
