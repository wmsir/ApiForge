import {
  CheckCircle2, FileClock, GitPullRequest, KeyRound, Loader2, Lock,
  LogIn, RefreshCw, Shield, UserPlus,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import {
  teamHubApproveProposal, teamHubListAudit, teamHubListProposals,
  teamHubLoginUser, teamHubRegisterUser, teamHubSetAccessPolicy,
  teamHubSubmitProposal, teamHubSyncEncryptedEnv,
} from "../../services/v060Bridge";
import type { CollectionFile } from "../../types/api";
import type { TeamRole } from "../../types/v040";
import type { TeamAuditEntry, TeamProposal } from "../../types/v060";

export interface TeamHubEnterpriseTabProps {
  dict: I18nDict;
  hubUrl: string;
  token: string;
  activeCol: CollectionFile | null;
  onTokenIssued: (token: string, hubUrl?: string) => void;
  onNotify: (msg: string) => void;
}

const INP = "w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function TeamHubEnterpriseTab({
  dict, hubUrl, token, activeCol, onTokenIssued, onNotify,
}: TeamHubEnterpriseTabProps) {
  const [section, setSection] = useState<"accounts" | "access" | "proposals" | "env">("accounts");
  const [busy, setBusy] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [regUser, setRegUser] = useState("");
  const [regPass, setRegPass] = useState("");
  const [regRole, setRegRole] = useState<TeamRole>("editor");
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");

  const [accessPass, setAccessPass] = useState("");
  const [allowedIps, setAllowedIps] = useState("127.0.0.1, 192.168.1.0/24");

  const [propTitle, setPropTitle] = useState("");
  const [proposals, setProposals] = useState<TeamProposal[]>([]);
  const [auditLogs, setAuditLogs] = useState<TeamAuditEntry[]>([]);

  const [envPass, setEnvPass] = useState("");
  const [envJson, setEnvJson] = useState('{\n  "API_BASE": "https://api.example.com",\n  "API_KEY": "secret-token"\n}');
  const [envSummary, setEnvSummary] = useState<string | null>(null);

  const refreshGov = useCallback(async () => {
    if (!hubUrl.trim() || !token.trim()) return;
    setBusy("gov");
    setErrMsg(null);
    try {
      const [props, audits] = await Promise.all([
        teamHubListProposals(hubUrl.trim(), token.trim()),
        teamHubListAudit(hubUrl.trim(), token.trim()),
      ]);
      setProposals(props);
      setAuditLogs(audits);
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [hubUrl, token]);

  useEffect(() => {
    if (section === "proposals" && hubUrl.trim() && token.trim()) void refreshGov();
  }, [section, hubUrl, token, refreshGov]);

  const handleRegister = async () => {
    if (busy || !regUser.trim() || !regPass) return;
    setBusy("reg"); setErrMsg(null); setNotice(null);
    try {
      const user = await teamHubRegisterUser(regUser.trim(), regPass, regRole);
      const msg = `${tr(dict, "teamEntRegistered", "Registered")}: ${user.username} (${user.role})`;
      setNotice(msg); onNotify(msg);
      setRegUser(""); setRegPass("");
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleLogin = async () => {
    if (busy || !hubUrl.trim() || !loginUser.trim() || !loginPass) return;
    setBusy("login"); setErrMsg(null); setNotice(null);
    try {
      const res = await teamHubLoginUser(hubUrl.trim(), loginUser.trim(), loginPass);
      if (!res.ok || !res.token) {
        const m = res.error || tr(dict, "teamEntLoginFailed", "Login failed");
        setErrMsg(m); onNotify(m); return;
      }
      onTokenIssued(res.token, hubUrl.trim());
      const msg = `${tr(dict, "teamEntLoggedIn", "Signed in as")} ${res.username} (${res.role})`;
      setNotice(msg); onNotify(msg);
      setLoginPass("");
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleSaveAccess = async () => {
    if (busy) return;
    setBusy("access"); setErrMsg(null); setNotice(null);
    try {
      const ips = allowedIps.split(/[,\n\r]+/).map((s) => s.trim()).filter(Boolean);
      const ok = await teamHubSetAccessPolicy({ password: accessPass, allowedIps: ips });
      if (!ok) { setErrMsg(tr(dict, "teamHubSyncFailed", "Failed to update policy")); return; }
      const msg = `${tr(dict, "teamEntPolicySaved", "Access policy updated")} (${ips.length} IP rules)`;
      setNotice(msg); onNotify(msg);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleSubmitProposal = async () => {
    if (busy || !hubUrl.trim() || !token.trim() || !activeCol) return;
    setBusy("submit-prop"); setErrMsg(null); setNotice(null);
    try {
      const title = propTitle.trim() || `Update ${activeCol.name}`;
      const created = await teamHubSubmitProposal(hubUrl.trim(), token.trim(), title, JSON.stringify(activeCol));
      setPropTitle("");
      const msg = `${tr(dict, "teamEntPropSubmitted", "Proposal submitted")}: ${created.title}`;
      setNotice(msg); onNotify(msg);
      await refreshGov();
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleApproveProposal = async (proposalId: string) => {
    if (busy || !hubUrl.trim() || !token.trim()) return;
    setBusy(`approve-${proposalId}`); setErrMsg(null); setNotice(null);
    try {
      const updated = await teamHubApproveProposal(hubUrl.trim(), token.trim(), proposalId);
      const msg = `${tr(dict, "teamEntPropApproved", "Approved & merged")}: ${updated.title}`;
      setNotice(msg); onNotify(msg);
      await refreshGov();
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleEnvSync = async (mode: "push" | "pull") => {
    if (busy || !hubUrl.trim() || !token.trim() || !envPass.trim()) return;
    setBusy(`env-${mode}`); setErrMsg(null); setNotice(null);
    try {
      const res = await teamHubSyncEncryptedEnv(
        hubUrl.trim(), token.trim(), envPass, mode, mode === "push" ? envJson : undefined,
      );
      if (!res.ok) {
        const m = res.error || res.summary || tr(dict, "teamHubSyncFailed", "Sync failed");
        setErrMsg(m); onNotify(m); return;
      }
      if (mode === "pull" && res.envJson) setEnvJson(res.envJson);
      setEnvSummary(res.summary);
      onNotify(res.summary);
    } catch (err) { setErrMsg(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const subTabs = [
    { id: "accounts" as const, label: tr(dict, "teamEntTabAccounts", "Accounts & Login"), icon: KeyRound },
    { id: "access" as const, label: tr(dict, "teamEntTabAccess", "Access Policy"), icon: Shield },
    { id: "proposals" as const, label: tr(dict, "teamEntTabProposals", "PR Proposals & Audit"), icon: GitPullRequest },
    { id: "env" as const, label: tr(dict, "teamEntTabEnv", "Encrypted Env Sync"), icon: Lock },
  ];

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-1.5 flex-wrap">
        {subTabs.map((st) => {
          const Icon = st.icon;
          return (
            <button
              key={st.id}
              type="button"
              onClick={() => { setSection(st.id); setErrMsg(null); setNotice(null); }}
              className={`px-2.5 py-1.5 rounded-md border font-medium inline-flex items-center gap-1.5 cursor-pointer ${section === st.id ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/60"}`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{st.label}</span>
            </button>
          );
        })}
      </div>

      {errMsg && <div className="px-3 py-2 rounded-lg border border-rose-500/40 bg-rose-950/60 text-rose-300 font-mono text-[11px] break-all">{errMsg}</div>}
      {notice && <div className="px-3 py-2 rounded-lg border border-emerald-500/40 bg-emerald-950/40 text-emerald-300 text-[11px]">{notice}</div>}

      {section === "accounts" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-2.5">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100"><UserPlus className="w-4 h-4 text-indigo-400" /><span>{tr(dict, "teamEntRegTitle", "Register Team Account")}</span></div>
            <input value={regUser} onChange={(e) => setRegUser(e.target.value)} placeholder={tr(dict, "teamEntUsernamePh", "Username")} className={`${INP} font-mono`} />
            <input type="password" value={regPass} onChange={(e) => setRegPass(e.target.value)} placeholder={tr(dict, "teamEntPasswordPh", "Password")} className={`${INP} font-mono`} />
            <div className="flex items-center gap-2">
              <select value={regRole} onChange={(e) => setRegRole(e.target.value as TeamRole)} className={`${INP} w-28`}>
                <option value="admin" className="bg-slate-900">Admin</option>
                <option value="editor" className="bg-slate-900">Editor</option>
                <option value="viewer" className="bg-slate-900">Viewer</option>
              </select>
              <button type="button" disabled={busy !== null || !regUser.trim() || !regPass} onClick={() => void handleRegister()} className="flex-1 px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer">
                {busy === "reg" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
                <span>{tr(dict, "teamEntRegisterBtn", "Register")}</span>
              </button>
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-2.5">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100"><LogIn className="w-4 h-4 text-emerald-400" /><span>{tr(dict, "teamEntLoginTitle", "Sign In & Auto-Fill Hub Token")}</span></div>
            <input value={loginUser} onChange={(e) => setLoginUser(e.target.value)} placeholder={tr(dict, "teamEntUsernamePh", "Username")} className={`${INP} font-mono`} />
            <input type="password" value={loginPass} onChange={(e) => setLoginPass(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleLogin(); } }} placeholder={tr(dict, "teamEntPasswordPh", "Password")} className={`${INP} font-mono`} />
            <button type="button" disabled={busy !== null || !hubUrl.trim() || !loginUser.trim() || !loginPass} onClick={() => void handleLogin()} className="w-full px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer">
              {busy === "login" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5" />}
              <span>{tr(dict, "teamEntLoginBtn", "Login & Activate Token")}</span>
            </button>
          </div>
        </div>
      )}

      {section === "access" && (
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100"><Shield className="w-4 h-4 text-amber-400" /><span>{tr(dict, "teamEntPolicyTitle", "Docs & Mock Gateway Access Protection")}</span></div>
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">{tr(dict, "teamEntDocsPass", "Docs / Mock Access Password (leave blank to disable)")}</span>
            <input type="password" value={accessPass} onChange={(e) => setAccessPass(e.target.value)} placeholder="Optional shared password" className={`${INP} font-mono`} />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400">{tr(dict, "teamEntIpAllowlist", "Allowed Peer IPs / Prefixes (comma or newline separated)")}</span>
            <textarea rows={3} value={allowedIps} onChange={(e) => setAllowedIps(e.target.value)} className={`${INP} font-mono resize-y`} />
          </label>
          <button type="button" disabled={busy !== null} onClick={() => void handleSaveAccess()} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {busy === "access" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Shield className="w-3.5 h-3.5" />}
            <span>{tr(dict, "teamEntSavePolicyBtn", "Apply Access Policy")}</span>
          </button>
        </div>
      )}

      {section === "proposals" && (
        <div className="space-y-3">
          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-100 inline-flex items-center gap-1.5"><GitPullRequest className="w-4 h-4 text-indigo-400" /><span>{tr(dict, "teamEntPropTitle", "Change Proposals (PR Review)")}</span></span>
              <button type="button" disabled={busy !== null || !hubUrl.trim() || !token.trim()} onClick={() => void refreshGov()} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                <RefreshCw className={`w-3 h-3 ${busy === "gov" ? "animate-spin" : ""}`} /><span>{tr(dict, "gitRefresh", "Refresh")}</span>
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input value={propTitle} onChange={(e) => setPropTitle(e.target.value)} placeholder={activeCol ? `Propose changes for ${activeCol.name}...` : "Proposal title..."} className={`${INP} flex-1`} />
              <button type="button" disabled={busy !== null || !activeCol || !hubUrl.trim() || !token.trim()} onClick={() => void handleSubmitProposal()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold shrink-0 cursor-pointer">
                {tr(dict, "teamEntSubmitPropBtn", "Submit Proposal")}
              </button>
            </div>
            <div className="space-y-1.5 max-h-36 overflow-y-auto">
              {proposals.length === 0 ? <div className="py-3 text-center text-slate-500">{tr(dict, "teamEntNoProps", "No change proposals yet.")}</div> : proposals.map((p) => (
                <div key={p.id} className="px-2.5 py-2 rounded-lg border border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate">{p.title} <span className="font-mono text-[10px] text-slate-400">({p.collectionName})</span></div>
                    <div className="text-[10px] font-mono text-slate-400">{p.author} · {p.status} · {new Date(p.createdAtMs).toLocaleString()}</div>
                  </div>
                  {p.status === "open" ? (
                    <button type="button" disabled={busy !== null} onClick={() => void handleApproveProposal(p.id)} className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer">
                      <CheckCircle2 className="w-3 h-3" /><span>{tr(dict, "teamEntApproveBtn", "Approve & Merge")}</span>
                    </button>
                  ) : (
                    <span className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-950 text-emerald-300 font-mono text-[10px] uppercase shrink-0">{p.status}</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-2">
            <div className="font-semibold text-slate-100 inline-flex items-center gap-1.5"><FileClock className="w-4 h-4 text-sky-400" /><span>{tr(dict, "teamEntAuditTitle", "Audit Log")} ({auditLogs.length})</span></div>
            <div className="space-y-1 max-h-36 overflow-y-auto font-mono text-[11px]">
              {auditLogs.length === 0 ? <div className="py-3 text-center text-slate-500 font-sans">{tr(dict, "teamEntNoAudit", "No audit events recorded yet.")}</div> : auditLogs.map((a) => (
                <div key={a.id} className="px-2.5 py-1.5 rounded border border-slate-800 bg-slate-900/60 flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate"><span className="text-indigo-300 font-semibold">{a.action}</span> <span className="text-slate-300">{a.target}</span> <span className="text-slate-500">{a.detail}</span></div>
                  <span className="text-[10px] text-slate-400 shrink-0">{a.actor} ({a.role}) · {new Date(a.timestampMs).toLocaleTimeString()}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {section === "env" && (
        <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-2.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100"><Lock className="w-4 h-4 text-emerald-400" /><span>{tr(dict, "teamEntEnvTitle", "End-to-End Encrypted Environment Sync")}</span></div>
          <input type="password" value={envPass} onChange={(e) => setEnvPass(e.target.value)} placeholder={tr(dict, "teamEntPassphrasePh", "Shared AES-256 encryption passphrase")} className={`${INP} font-mono`} />
          <textarea rows={5} value={envJson} onChange={(e) => setEnvJson(e.target.value)} className={`${INP} font-mono resize-y`} />
          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" disabled={busy !== null || !hubUrl.trim() || !token.trim() || !envPass.trim()} onClick={() => void handleEnvSync("push")} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold cursor-pointer">
              {busy === "env-push" ? "..." : tr(dict, "teamEntEncPushBtn", "Encrypted Push")}
            </button>
            <button type="button" disabled={busy !== null || !hubUrl.trim() || !token.trim() || !envPass.trim()} onClick={() => void handleEnvSync("pull")} className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold cursor-pointer">
              {busy === "env-pull" ? "..." : tr(dict, "teamEntEncPullBtn", "Encrypted Pull")}
            </button>
            {envSummary && <span className="text-[11px] font-mono text-emerald-300">{envSummary}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
