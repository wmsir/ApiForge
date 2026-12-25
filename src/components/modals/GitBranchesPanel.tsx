import { AlertTriangle, Check, GitBranch, GitMerge, Loader2, Plus, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import {
  gitWorkspaceCheckout, gitWorkspaceMerge, gitWorkspaceResolve,
} from "../../services/v030Bridge";
import type { GitBranchInfo, GitMergeResult, GitResolveAction } from "../../types/v030";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

export interface GitBranchesPanelProps {
  dict: I18nDict;
  branchInfo: GitBranchInfo | null;
  busy: boolean;
  onRefreshAll: () => Promise<void>;
  onRefreshWorkspace: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export function GitBranchesPanel({
  dict, branchInfo, busy, onRefreshAll, onRefreshWorkspace, onNotify,
}: GitBranchesPanelProps) {
  const [newBranch, setNewBranch] = useState("");
  const [mergeTarget, setMergeTarget] = useState("");
  const [activeOp, setActiveOp] = useState<string | null>(null);

  const localBranches = useMemo(() => {
    if (!branchInfo) return [];
    const list = [...branchInfo.local];
    if (branchInfo.current && !list.includes(branchInfo.current)) list.unshift(branchInfo.current);
    return list;
  }, [branchInfo]);

  const mergeCandidates = useMemo(() => {
    if (!branchInfo) return [];
    const all = [...branchInfo.local, ...branchInfo.remote];
    return Array.from(new Set(all)).filter((b) => b && b !== branchInfo.current);
  }, [branchInfo]);

  useEffect(() => {
    if (!mergeTarget || !mergeCandidates.includes(mergeTarget)) {
      setMergeTarget(mergeCandidates[0] ?? "");
    }
  }, [mergeCandidates, mergeTarget]);

  if (!branchInfo) return null;

  const disabled = busy || activeOp !== null;
  const hasConflictBanner = branchInfo.merging || branchInfo.conflicts.length > 0;

  const runAfterMutation = async (toastMsg: string) => {
    await onRefreshWorkspace();
    await onRefreshAll();
    if (toastMsg) onNotify(toastMsg);
  };

  const handleCheckout = async (branch: string, create: boolean) => {
    const target = branch.trim();
    if (!target || disabled) return;
    if (!create && target === branchInfo.current) return;
    setActiveOp(create ? "create" : "switch");
    try {
      const out = await gitWorkspaceCheckout(target, create);
      if (create) setNewBranch("");
      await runAfterMutation(out || tr(dict, "gitCheckoutDone", "Switched branch"));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setActiveOp(null);
    }
  };

  const handleMerge = async () => {
    const target = mergeTarget.trim();
    if (!target || disabled) return;
    setActiveOp("merge");
    try {
      const res: GitMergeResult = await gitWorkspaceMerge(target);
      await runAfterMutation(
        res.summary || (res.ok ? tr(dict, "gitMergeDone", "Merge completed") : tr(dict, "gitMergeConflict", "Merge reported conflicts"))
      );
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setActiveOp(null);
    }
  };

  const handleResolve = async (action: GitResolveAction, filePath?: string) => {
    if (disabled) return;
    setActiveOp(`${action}:${filePath ?? ""}`);
    try {
      const out = await gitWorkspaceResolve(action, filePath);
      await runAfterMutation(out || tr(dict, "gitResolveDone", "Conflict action applied"));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setActiveOp(null);
    }
  };

  return (
    <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/60 space-y-2 text-xs">
      <div className="flex items-center gap-2 flex-wrap">
        <div className="inline-flex items-center gap-1.5">
          <GitBranch className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <select
            aria-label={tr(dict, "gitCurrentBranch", "Current Branch")}
            value={branchInfo.current}
            disabled={disabled}
            onChange={(e) => void handleCheckout(e.target.value, false)}
            className="h-7 px-2 rounded-md border border-slate-700 bg-slate-900 font-mono text-indigo-300 outline-none focus:border-indigo-500 disabled:opacity-50"
          >
            {localBranches.map((b) => (
              <option key={b} value={b} className="bg-slate-900 text-slate-100">{b}</option>
            ))}
          </select>
        </div>

        <div className="inline-flex items-center gap-1">
          <input
            value={newBranch}
            onChange={(e) => setNewBranch(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleCheckout(newBranch, true); } }}
            disabled={disabled}
            placeholder={tr(dict, "gitNewBranchPlaceholder", "+ New Branch...")}
            aria-label={tr(dict, "gitNewBranchPlaceholder", "New branch name")}
            className="h-7 w-36 px-2 rounded-md border border-slate-700 bg-slate-900 font-mono text-slate-100 outline-none focus:border-indigo-500 disabled:opacity-50"
          />
          <button
            type="button"
            disabled={disabled || !newBranch.trim()}
            onClick={() => void handleCheckout(newBranch, true)}
            className="h-7 px-2.5 rounded-md border border-indigo-500/40 bg-indigo-950/70 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {activeOp === "create" ? <Loader2 className="w-3 h-3 animate-spin" /> : <Plus className="w-3 h-3" />}
            <span>{tr(dict, "gitCreateBranch", "Create")}</span>
          </button>
        </div>

        <div className="inline-flex items-center gap-1 ml-auto">
          <GitMerge className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <select
            aria-label={tr(dict, "gitMergeTarget", "Branch to merge")}
            value={mergeTarget}
            disabled={disabled || mergeCandidates.length === 0}
            onChange={(e) => setMergeTarget(e.target.value)}
            className="h-7 max-w-40 px-2 rounded-md border border-slate-700 bg-slate-900 font-mono text-slate-200 outline-none focus:border-indigo-500 disabled:opacity-40"
          >
            {mergeCandidates.length === 0 ? (
              <option value="">{tr(dict, "gitNoOtherBranches", "No other branches")}</option>
            ) : (
              mergeCandidates.map((b) => (
                <option key={b} value={b} className="bg-slate-900 text-slate-100">{b}</option>
              ))
            )}
          </select>
          <button
            type="button"
            disabled={disabled || !mergeTarget}
            onClick={() => void handleMerge()}
            className="h-7 px-2.5 rounded-md border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {activeOp === "merge" ? <Loader2 className="w-3 h-3 animate-spin" /> : <GitMerge className="w-3 h-3" />}
            <span>{tr(dict, "gitMergeBtn", "Merge")}</span>
          </button>
        </div>
      </div>

      {hasConflictBanner && (
        <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/50 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-rose-200 font-semibold">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{tr(dict, "gitMergeConflictsTitle", "Merge in progress — resolve conflicted files")}</span>
              <span className="px-1.5 py-0.5 rounded bg-rose-900/80 text-rose-200 font-mono text-[10px]">
                {branchInfo.conflicts.length}
              </span>
            </div>
            <button
              type="button"
              disabled={disabled}
              onClick={() => void handleResolve("abort")}
              className="px-2.5 py-1 rounded-md border border-rose-500/50 bg-rose-900/70 text-rose-100 hover:bg-rose-600 disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>{tr(dict, "gitAbortMerge", "Abort Merge")}</span>
            </button>
          </div>

          {branchInfo.conflicts.length > 0 && (
            <div className="space-y-1 max-h-32 overflow-y-auto">
              {branchInfo.conflicts.map((file) => (
                <div
                  key={file}
                  className="px-2 py-1 rounded border border-rose-500/30 bg-slate-950/80 flex items-center justify-between gap-2 flex-wrap"
                >
                  <span className="font-mono text-[11px] text-rose-200 truncate">{file}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => void handleResolve("ours", file)}
                      className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 text-[11px] cursor-pointer"
                    >
                      {tr(dict, "gitKeepOurs", "Keep Ours")}
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => void handleResolve("theirs", file)}
                      className="px-2 py-0.5 rounded border border-amber-500/40 bg-amber-950/60 text-amber-300 hover:bg-amber-600 hover:text-white disabled:opacity-40 text-[11px] cursor-pointer"
                    >
                      {tr(dict, "gitKeepTheirs", "Keep Theirs")}
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => void handleResolve("stage", file)}
                      className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-600 hover:text-white disabled:opacity-40 text-[11px] inline-flex items-center gap-0.5 cursor-pointer"
                    >
                      <Check className="w-3 h-3" />
                      <span>{tr(dict, "gitMarkResolved", "Mark Resolved")}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
