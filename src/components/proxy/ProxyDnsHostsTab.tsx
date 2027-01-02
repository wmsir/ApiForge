import {
  AlertTriangle, Check, Copy, FileText, Globe, Loader2, Play, Plus, RefreshCw, RotateCcw,
  Save, Search, Shield, Terminal, Trash2, X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  applyTunRoutes, getTunRouteStatus, listDnsHostRules, resolveDnsHostPreview,
  rollbackTunRoutes, saveDnsHostRules,
} from "../../services/v090Bridge";
import type { DnsHostRule, DnsResolvePreview, TunRouteStatus } from "../../types/v090";

export interface ProxyDnsHostsTabProps {
  dict: I18nDict;
  proxyPort: number;
  onNotify: (msg: string) => void;
}

const INP = "px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseHostPort(token: string): { host: string; port: number | null } {
  const m = /^([^:]+):(\d{1,5})$/.exec(token);
  if (m?.[1] && m[2]) {
    const p = Number(m[2]);
    if (p >= 1 && p <= 65535) return { host: m[1], port: p };
  }
  return { host: token, port: null };
}

function parseHostsPaste(raw: string): DnsHostRule[] {
  const out: DnsHostRule[] = [];
  const seed = Date.now().toString(36);
  let idx = 0;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const hash = line.indexOf("#");
    const tokens = (hash >= 0 ? line.slice(0, hash) : line).trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;
    const comment = hash >= 0 ? line.slice(hash + 1).trim() : "";
    const ipPart = /^([0-9.]+):(\d{1,5})$/.test(tokens[0] ?? "") ? parseHostPort(tokens[0] ?? "") : { host: tokens[0] ?? "", port: null };
    for (let i = 1; i < tokens.length; i++) {
      const hp = parseHostPort(tokens[i] ?? "");
      if (hp.host) out.push({ id: `dns-${seed}-${++idx}`, pattern: hp.host, targetIp: ipPart.host, portOverride: hp.port ?? ipPart.port, enabled: true, comment });
    }
  }
  return out;
}

function formatHostsExport(rules: DnsHostRule[]): string {
  return rules
    .map((r) => `${r.enabled ? "" : "# "}${r.portOverride ? `${r.targetIp}:${r.portOverride}` : r.targetIp}\t${r.pattern}${r.comment.trim() ? ` # ${r.comment.trim()}` : ""}`)
    .join("\n");
}

export function ProxyDnsHostsTab({ dict, proxyPort, onNotify }: ProxyDnsHostsTabProps) {
  const uid = useId();
  const safePort = Number.isFinite(proxyPort) && proxyPort > 0 ? Math.min(65535, Math.floor(proxyPort)) : 8899;
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [rules, setRules] = useState<DnsHostRule[]>([]);
  const [dirty, setDirty] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [testHost, setTestHost] = useState("v1.api.prod.com");
  const [testPort, setTestPort] = useState(443);
  const [preview, setPreview] = useState<DnsResolvePreview | null>(null);
  const [tunStatus, setTunStatus] = useState<TunRouteStatus | null>(null);
  const [tunDryRun, setTunDryRun] = useState(true);
  const [tunProcs, setTunProcs] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setBusy("load");
    try {
      const [loadedRules, status] = await Promise.all([listDnsHostRules(), getTunRouteStatus()]);
      setRules(loadedRules);
      setDirty(false);
      setTunStatus(status);
      setTunDryRun(status.dryRun);
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  }, [onNotify]);

  useEffect(() => {
    void loadAll();
    return () => { if (copyTimer.current) clearTimeout(copyTimer.current); };
  }, [loadAll]);

  const copyText = (key: string, text: string) => {
    if (!text) return;
    void copyTextToClipboard(text).then(() => {
      setCopiedKey(key);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedKey(null), 1400);
      onNotify(tr(dict, "copied", "Copied"));
    }).catch((err) => onNotify(extractErrorMessage(err)));
  };

const addRule = () => { setRules((prev) => [{ id: `dns-${Date.now().toString(36)}-${prev.length + 1}`, pattern: "*.api.prod.com", targetIp: "127.0.0.1", portOverride: null, enabled: true, comment: "" }, ...prev]); setDirty(true); };
  const updateRule = (id: string, patch: Partial<DnsHostRule>) => { setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r))); setDirty(true); };
  const deleteRule = (id: string) => { setRules((prev) => prev.filter((r) => r.id !== id)); setDirty(true); };

  const handleSaveRules = async () => {
    if (busy) return;
    setBusy("save");
    try {
      setRules(await saveDnsHostRules(rules));
      setDirty(false);
      onNotify(tr(dict, "proxyDnsSaved", "DNS host override rules saved & applied"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleImportHosts = () => {
    const imported = parseHostsPaste(importText);
    if (imported.length === 0) { onNotify(tr(dict, "proxyDnsImportEmpty", "No valid hosts entries found (expected: <ip> <host>)")); return; }
    setRules((prev) => [...imported, ...prev]);
    setDirty(true);
    setImportText("");
    setShowImport(false);
    onNotify(`${tr(dict, "proxyDnsImported", "Imported hosts rules")}: ${imported.length}`);
  };

  const handleResolveTest = async () => {
    if (busy || !testHost.trim()) return;
    setBusy("resolve");
    try {
      if (dirty) { setRules(await saveDnsHostRules(rules)); setDirty(false); }
      setPreview(await resolveDnsHostPreview(testHost.trim(), Math.max(1, Math.min(65535, Math.floor(testPort) || 443))));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleApplyTun = async () => {
    if (busy) return;
    setBusy("tun-apply");
    try {
      const includeProcesses = tunProcs.split(",").map((s) => s.trim()).filter(Boolean);
      const next = await applyTunRoutes({ listenPort: safePort, includeProcesses, dryRun: tunDryRun });
      setTunStatus(next);
      onNotify(next.output || tr(dict, "proxyTunApplied", "TUN route rules processed"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleRollbackTun = async () => {
    if (busy) return;
    setBusy("tun-rollback");
    try {
      const next = await rollbackTunRoutes();
      setTunStatus(next);
      onNotify(next.output || tr(dict, "proxyTunRolledBack", "OS TUN routes safely rolled back"));
    } catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const activeCount = rules.filter((r) => r.enabled).length;

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
      <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <Globe className="w-4 h-4 text-indigo-400" />
            <span>{tr(dict, "proxyDnsTitle", "DNS Spoofing & Custom Hosts Map")}</span>
            <span className="px-2 py-0.5 rounded-full border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 font-mono text-[10px]">{activeCount}/{rules.length}</span>
            {dirty && <span className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-950/60 text-amber-300 text-[10px]">{tr(dict, "unsaved", "Unsaved")}</span>}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" onClick={() => setShowImport((v) => !v)} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              <FileText className="w-3.5 h-3.5 text-sky-400" /><span>{tr(dict, "proxyDnsImportBtn", "Paste /etc/hosts")}</span>
            </button>
            <button type="button" disabled={rules.length === 0} onClick={() => copyText("hosts", formatHostsExport(rules))} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
              {copiedKey === "hosts" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}<span>{tr(dict, "copy", "Copy")}</span>
            </button>
            <button type="button" onClick={addRule} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "proxyAddRule", "Add Rule")}</span>
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void handleSaveRules()} className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyApplyRules", "Apply Rules")}</span>
            </button>
          </div>
        </div>

        {showImport && (
          <div className="p-3 rounded-lg border border-sky-500/35 bg-slate-950/90 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-sky-300">{tr(dict, "proxyDnsImportTitle", "Bulk Import /etc/hosts Lines")}</span>
              <button type="button" onClick={() => setShowImport(false)} aria-label={tr(dict, "close", "Close")} className="text-slate-400 hover:text-slate-200 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
            </div>
            <textarea rows={4} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={"127.0.0.1 *.api.prod.com # local backend\n10.0.0.12 staging.service.local:8443"} className={`${INP} w-full font-mono resize-y`} />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">{tr(dict, "proxyDnsImportHint", "Supports <ip> <host1> [host2], optional :port, and # comments.")}</span>
              <button type="button" disabled={!importText.trim()} onClick={handleImportHosts} className="px-3 py-1 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-semibold cursor-pointer">{tr(dict, "proxyImportBtn", "Import")}</button>
            </div>
          </div>
        )}

        {rules.length === 0 ? (
          <div className="p-6 text-center text-slate-500 border border-dashed border-slate-800 rounded-lg">{tr(dict, "proxyDnsEmpty", "No DNS override rules yet. Add a wildcard rule or paste /etc/hosts entries.")}</div>
        ) : (
          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
            {rules.map((r) => (
              <div key={r.id} className="p-2 rounded-lg border border-slate-800 bg-slate-950/70 flex items-center gap-2 flex-wrap">
                <input type="checkbox" checked={r.enabled} onChange={(e) => updateRule(r.id, { enabled: e.target.checked })} aria-label={tr(dict, "enabled", "Enabled")} className="accent-indigo-500 cursor-pointer" />
                <input value={r.pattern} onChange={(e) => updateRule(r.id, { pattern: e.target.value })} placeholder="*.api.prod.com" aria-label="Host pattern" className={`${INP} flex-1 min-w-36 font-mono`} />
                <span className="text-slate-500">→</span>
                <input value={r.targetIp} onChange={(e) => updateRule(r.id, { targetIp: e.target.value })} placeholder="127.0.0.1" aria-label="Target IP" className={`${INP} w-32 font-mono text-emerald-300`} />
                <input
                  type="number" min={1} max={65535} value={r.portOverride ?? ""}
                  onChange={(e) => { const n = Number(e.target.value.trim()); updateRule(r.id, { portOverride: e.target.value.trim() && Number.isFinite(n) && n >= 1 && n <= 65535 ? Math.floor(n) : null }); }}
                  placeholder={tr(dict, "port", "Port")} aria-label="Optional port override" className={`${INP} w-20 font-mono`}
                />
                <input value={r.comment} onChange={(e) => updateRule(r.id, { comment: e.target.value })} placeholder={tr(dict, "comment", "Comment")} aria-label="Rule comment" className={`${INP} w-32`} />
                <button type="button" onClick={() => deleteRule(r.id)} aria-label={tr(dict, "delete", "Delete")} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
              </div>
            ))}
          </div>
        )}

        <div className="pt-2 border-t border-slate-800 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 inline-flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5 text-indigo-400" /><span>{tr(dict, "proxyDnsResolveTester", "Live Resolve Preview Tester")}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <input value={testHost} onChange={(e) => setTestHost(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void handleResolveTest(); } }} placeholder="v1.api.prod.com" aria-label="Test hostname" className={`${INP} flex-1 min-w-44 font-mono`} />
            <input type="number" min={1} max={65535} value={testPort} onChange={(e) => setTestPort(Number(e.target.value) || 443)} aria-label="Test port" className={`${INP} w-20 font-mono`} />
            <button type="button" disabled={busy !== null || !testHost.trim()} onClick={() => void handleResolveTest()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busy === "resolve" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyDnsTestBtn", "Test Resolve")}</span>
            </button>
          </div>
          {preview && (
            <div className={`p-2 rounded-lg border font-mono text-[11px] flex items-center justify-between gap-2 flex-wrap ${preview.matched ? "border-emerald-500/40 bg-emerald-950/35 text-emerald-200" : "border-slate-800 bg-slate-950 text-slate-400"}`}>
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${preview.matched ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-800 text-slate-400"}`}>{preview.matched ? "MATCHED" : "SYSTEM DNS"}</span>
                <span>{preview.host}:{preview.port}</span>
                {preview.matched && preview.resolvedIp && (<><span className="text-slate-500">→</span><span className="text-emerald-300 font-semibold">{preview.resolvedIp}:{preview.resolvedPort}</span></>)}
              </div>
              {preview.pattern && <span className="text-[10px] text-indigo-300">rule: {preview.pattern}</span>}
            </div>
          )}
        </div>
      </section>

      <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <Shield className="w-4 h-4 text-emerald-400" />
            <span>{tr(dict, "proxyTunGuardTitle", "OS TUN Route Guard")}</span>
            <span className={`px-2 py-0.5 rounded-full border font-mono text-[10px] ${tunStatus?.active ? "border-emerald-500/40 bg-emerald-950/70 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>
              {tunStatus?.active ? tr(dict, "active", "Active") : tr(dict, "idle", "Idle")} · :{tunStatus?.listenPort || safePort}
            </span>
            {tunStatus?.platform && <span className="px-1.5 py-0.5 rounded border border-slate-800 bg-slate-950 font-mono text-[10px] text-slate-400">{tunStatus.platform}</span>}
          </div>
          <button type="button" disabled={busy !== null} onClick={() => void loadAll()} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
            <RefreshCw className={`w-3 h-3 text-indigo-400 ${busy === "load" ? "animate-spin" : ""}`} /><span>{tr(dict, "refresh", "Refresh")}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <label htmlFor={`${uid}-dry`} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-800 bg-slate-950 text-slate-200 cursor-pointer select-none">
            <input id={`${uid}-dry`} type="checkbox" checked={tunDryRun} onChange={(e) => setTunDryRun(e.target.checked)} className="accent-indigo-500" />
            <span>{tr(dict, "proxySimDryRun", "Dry-Run")}</span>
          </label>
          <input value={tunProcs} onChange={(e) => setTunProcs(e.target.value)} placeholder={tr(dict, "proxyTpProcPh", "Process filter (e.g. curl, node, app)")} aria-label="TUN process filter" className={`${INP} flex-1 min-w-44 font-mono`} />
          <button type="button" disabled={busy !== null} onClick={() => void handleApplyTun()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {busy === "tun-apply" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyTunApplyBtn", "Apply Routes")}</span>
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void handleRollbackTun()} className="px-3 py-1.5 rounded-md border border-amber-500/40 bg-amber-950/60 text-amber-200 hover:bg-amber-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {busy === "tun-rollback" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyTunRollbackBtn", "Safe Rollback")}</span>
          </button>
        </div>

        {tunStatus && (
          <div className="space-y-2">
            {tunStatus.output && <div className="px-2.5 py-1.5 rounded border border-slate-800 bg-slate-950 text-slate-300 font-mono text-[11px]">{tunStatus.output}</div>}
            {tunStatus.warning && (
              <div className="px-2.5 py-1.5 rounded border border-amber-500/35 bg-amber-950/35 text-amber-200 text-[11px] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" /><span>{tunStatus.warning}</span>
              </div>
            )}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
              {([
                { key: "applied", title: tr(dict, "proxyTunAppliedCmds", "Applied Commands"), cmds: tunStatus.appliedCommands, cls: "text-emerald-300" },
                { key: "rollback", title: tr(dict, "proxyTunRollbackCmds", "Rollback Commands"), cmds: tunStatus.rollbackCommands, cls: "text-amber-300" },
              ] as const).map((blk) => (
                <div key={blk.key} className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
                  <div className="px-2.5 py-1.5 border-b border-slate-800 flex items-center justify-between text-[10px] text-slate-400">
                    <span className="font-semibold uppercase tracking-wide">{blk.title} ({blk.cmds.length})</span>
                    <button type="button" disabled={blk.cmds.length === 0} onClick={() => copyText(blk.key, blk.cmds.join("\n"))} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 disabled:opacity-40 cursor-pointer">
                      {copiedKey === blk.key ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}<span>{tr(dict, "copy", "Copy")}</span>
                    </button>
                  </div>
                  <pre className={`p-2 font-mono text-[10px] max-h-28 overflow-auto whitespace-pre-wrap break-all ${blk.cls}`}>
                    {blk.cmds.length > 0 ? blk.cmds.join("\n") : "--"}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
