import {
  Activity, Code2, Download, Gauge, GitFork, Globe, Laptop, OctagonAlert, Pencil, Play,
  Search, ShieldBan, ShieldCheck, Square, Trash2, Upload, Wifi,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { fmt, type I18nDict, type Locale } from "../../i18n";
import {
  copyTextToClipboard, extractErrorMessage, proxyClearEntries, proxyGetCaInfo, proxyGetRules, proxyInstallCa,
  proxyListEntries, proxyRegenerateCa, proxyResolveBreakpoint, proxyResolveScript,
  proxyReverseStatuses, proxySaveRules, proxyStartEx, proxyStop, proxySyncReverseProxies,
  proxyToggleSystemProxy, saveTextWithDialog, subscribeProxyBreakpoints, subscribeProxyScriptEval,
} from "../../services/tauriBridge";
import { syncCookiesFromProxyTraffic } from "../../services/v090Bridge";
import { EMPTY_UPSTREAM_PROXY } from "../../types/protocols";
import { EMPTY_PROXY_RULES } from "../../types/proxy";
import type {
  BreakpointDecision, BreakpointPauseEvent, CaCertInfo, HttpRequestSpec, HttpResponseData,
  ProxyRulesBundle, ProxyStatus, ProxyTrafficEntry, ReverseProxyRuntimeStatus,
} from "../../types/api";
import type { ProxyContextAction } from "../../types/v090";
import { buildCurlClient } from "../../utils/curl";
import { parseHarToProxyEntries } from "../../utils/cryptoTools";
import { exportProxyEntriesToHar } from "../../utils/harExport";
import { executeProxyScript } from "../../utils/proxyScriptRunner";
import { ProGateBanner } from "../ProGateBanner";
import { ProxyBreakpointModal } from "./ProxyBreakpointModal";
import { ProxyAdvancedNetTab } from "./ProxyAdvancedNetTab";
import { ProxyCaptureTree, type ProxyCaptureFilter } from "./ProxyCaptureTree";
import { ProxyDetailInspector } from "./ProxyDetailInspector";
import { ProxyDiffView } from "./ProxyDiffView";
import { ProxyMapRulesTab } from "./ProxyMapRulesTab";
import { ProxyCertAndMobileTab, ProxyReverseTab } from "./ProxyReverseAndCertTabs";
import { ProxyRewriteTab } from "./ProxyRewriteTab";
import {
  ProxyBreakpointTab, ProxyGatewayTab, ProxyMirrorTab, ProxyThrottleTab,
} from "./ProxyRulesTabs";
import { ProxyScriptTab } from "./ProxyScriptTab";
import { ProxySessionsBar } from "./ProxySessionsBar";
import { ProxyTrafficList } from "./ProxyTrafficList";

type ProxyTab = "traffic" | "map" | "rewrite" | "script" | "breakpoint" | "mirror" | "gateway" | "throttle" | "reverse" | "cert" | "advanced";

interface ProxyWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  isPro: boolean;
  status: ProxyStatus;
  entries: ProxyTrafficEntry[];
  onStatusChange: (status: ProxyStatus) => void;
  onEntriesChange: (entries: ProxyTrafficEntry[]) => void;
  onReplay: (entry: ProxyTrafficEntry) => void;
  onSaveToCollection?: (entry: ProxyTrafficEntry) => void;
  onSaveAsMock?: (req: HttpRequestSpec, resp: HttpResponseData) => void;
  onUnlockPro: (notice?: string) => void;
  onNotify: (msg: string) => void;
}

export function ProxyWorkbench(p: ProxyWorkbenchProps) {
  const { dict, locale, isPro, status, entries, onStatusChange, onEntriesChange, onUnlockPro, onNotify } = p;
  const [tab, setTab] = useState<ProxyTab>("traffic");
  const [port, setPort] = useState(status.port || 8899);
  const [mitmEnabled, setMitmEnabled] = useState(true);
  const [lanEnabled, setLanEnabled] = useState(false);
  const [filter, setFilter] = useState("");
  const deferredFilter = useDeferredValue(filter);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [bookmarks, setBookmarks] = useState<Set<string>>(() => new Set());
  const [diffPair, setDiffPair] = useState<{ left: ProxyTrafficEntry; right: ProxyTrafficEntry | null } | null>(null);
  const [rules, setRules] = useState<ProxyRulesBundle>(() => structuredClone(EMPTY_PROXY_RULES));
  const [caInfo, setCaInfo] = useState<CaCertInfo | null>(null);
  const [revStatuses, setRevStatuses] = useState<ReverseProxyRuntimeStatus[]>([]);
  const [bpQueue, setBpQueue] = useState<BreakpointPauseEvent[]>([]);
  const [activeSessionName, setActiveSessionName] = useState<string | null>(null);
  const [sessionEntries, setSessionEntries] = useState<ProxyTrafficEntry[] | null>(null);
  const [treeFilter, setTreeFilter] = useState<ProxyCaptureFilter>({ kind: "all", value: "" });
  const [extComposeTab, setExtComposeTab] = useState<"compose" | "repeat" | null>(null);
  const [mapSeed, setMapSeed] = useState<{ local?: string; remote?: string }>({});
  const harInputRef = useRef<HTMLInputElement>(null);
  const visibleEntries = sessionEntries ?? entries;

  useEffect(() => {
    if (!status.running && status.port) setPort(status.port);
  }, [status.port, status.running]);

  useEffect(() => {
    void proxyGetRules().then(setRules).catch(() => undefined);
    void proxyGetCaInfo().then(setCaInfo).catch(() => undefined);
    void proxyReverseStatuses().then(setRevStatuses).catch(() => undefined);
    let unsubBp: (() => void) | null = null;
    let unsubSc: (() => void) | null = null;
    void subscribeProxyBreakpoints((evt) => {
      setBpQueue((prev) => (prev.some((x) => x.id === evt.id) ? prev : [...prev, evt]));
    }).then((fn) => { unsubBp = fn; });
    void subscribeProxyScriptEval((evt) => {
      const res = executeProxyScript(evt);
      void proxyResolveScript(res).catch(() => undefined);
    }).then((fn) => { unsubSc = fn; });
    return () => { unsubBp?.(); unsubSc?.(); };
  }, []);

  const searchFiltered = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    return visibleEntries.filter((e) => {
      if (treeFilter.kind === "app" && (e.processName || "Unknown") !== treeFilter.value) return false;
      if (treeFilter.kind === "domain" && (e.host || "") !== treeFilter.value) return false;
      if (!q) return true;
      return e.url.toLowerCase().includes(q) || e.method.toLowerCase().includes(q) || String(e.status).includes(q) || (e.host ?? "").toLowerCase().includes(q);
    });
  }, [visibleEntries, deferredFilter, treeFilter]);

  const selected = useMemo(
    () => visibleEntries.find((e) => e.id === selectedId) ?? searchFiltered[0] ?? null,
    [visibleEntries, searchFiltered, selectedId]
  );

  const requirePro = (): boolean => {
    if (isPro) return true;
    onNotify(dict.proActionPrompt);
    onUnlockPro(dict.proActionPrompt);
    return false;
  };

  const handleToggle = async () => {
    if (!status.running && !requirePro()) return;
    try {
      if (status.running) { onStatusChange(await proxyStop()); return; }
      onStatusChange(await proxyStartEx({ port, mitmEnabled, lanEnabled, systemProxy: false }));
      onEntriesChange(await proxyListEntries());
      void proxyGetCaInfo().then(setCaInfo).catch(() => undefined);
      void proxyReverseStatuses().then(setRevStatuses).catch(() => undefined);
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleToggleSysProxy = async () => {
    if (!requirePro()) return;
    try {
      const next = await proxyToggleSystemProxy(!status.systemProxyEnabled, status.running ? status.port : port);
      onStatusChange(next);
      onNotify(next.systemProxyEnabled ? dict.proxySysProxyOn : dict.proxySysProxyOff);
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const saveBundle = async (next: ProxyRulesBundle = rules) => {
    if (!requirePro()) return;
    try { setRules(await proxySaveRules(next)); onNotify(dict.proxyRulesSaved); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleSyncReverse = async () => {
    if (!requirePro()) return;
    try { setRevStatuses(await proxySyncReverseProxies(rules.reverseProxies)); onNotify(dict.proxyRulesSaved); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleResolveBp = async (decision: BreakpointDecision) => {
    try { await proxyResolveBreakpoint(decision); setBpQueue((prev) => prev.filter((x) => x.id !== decision.id)); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleQuickRule = (kind: "rewrite" | "breakpoint" | "mirror" | "block", entry: ProxyTrafficEntry) => {
    const host = entry.host || (() => { try { return new URL(entry.url).host; } catch { return ""; } })();
    if (kind === "rewrite") {
      setRules((r) => ({ ...r, rewriteRules: [{ id: `rw-${Date.now()}`, name: entry.method, enabled: true, urlPattern: `*${entry.url.split("?")[0]}*`, method: entry.method, mode: "modify_response", targetUrl: "", statusOverride: entry.status, setHeaders: [], removeHeaders: [], setQuery: [], removeQuery: [], bodyReplacement: entry.responseBodyPreview, bodyFind: "", bodyReplace: "" }, ...r.rewriteRules] }));
      setTab("rewrite");
    } else if (kind === "breakpoint") {
      setRules((r) => ({ ...r, breakpointRules: [{ id: `bp-${Date.now()}`, name: host || entry.method, enabled: true, urlPattern: `*${entry.url.split("?")[0]}*`, method: entry.method, phase: "both" }, ...r.breakpointRules] }));
      setTab("breakpoint");
    } else if (kind === "mirror") {
      setRules((r) => ({ ...r, mirrorRules: [{ id: `mir-${Date.now()}`, name: host || "Mirror", enabled: true, sourceHost: host, targetHost: "127.0.0.1:8080", targetScheme: "http" }, ...r.mirrorRules] }));
      setTab("mirror");
    } else {
      setRules((r) => ({ ...r, gatewayRules: [{ id: `gw-${Date.now()}`, name: `Block ${host}`, enabled: true, urlPattern: `*${host || entry.url}*`, method: "", action: "block", blockStatus: 403, blockBody: "Blocked by ApiForge Gateway", suspendMs: 0 }, ...r.gatewayRules] }));
      setTab("gateway");
    }
  };

  const handleImportHar = async (file: File) => {
    try {
      const parsed = parseHarToProxyEntries(await file.text());
      if (parsed.length === 0) return;
      onEntriesChange([...parsed, ...entries]);
      onNotify(`${dict.proxyImportHar}: ${parsed.length}`);
    } catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handlePinDiff = (entry: ProxyTrafficEntry) => {
    if (!diffPair) { setDiffPair({ left: entry, right: null }); onNotify(dict.proxyPinnedDiffA); }
    else if (diffPair.left.id === entry.id) setDiffPair(null);
    else setDiffPair({ left: diffPair.left, right: entry });
  };

  const handleTrafficContextAction = (action: ProxyContextAction, entry: ProxyTrafficEntry) => {
    setSelectedId(entry.id);
    if (action === "compose") { setExtComposeTab("compose"); return; }
    if (action === "repeat_advanced") { setExtComposeTab("repeat"); return; }
    if (action === "pin_diff") { handlePinDiff(entry); return; }
    if (action === "copy_url") { void copyTextToClipboard(entry.url).then(() => onNotify(dict.copied)); return; }
    if (action === "copy_response") { void copyTextToClipboard(entry.responseBodyPreview || "").then(() => onNotify(dict.copied)); return; }
    if (action === "copy_curl") {
      const spec: HttpRequestSpec = { id: entry.id, name: entry.url, method: entry.method, url: entry.url, params: [], headers: entry.requestHeaders, auth: { type: "none" }, body: entry.requestBodyPreview ? { mode: "raw", content: entry.requestBodyPreview, content_type: "application/json" } : { mode: "none" }, assertions: [], timeoutMs: 15000, followRedirects: true };
      void copyTextToClipboard(buildCurlClient(spec, [], true)).then(() => onNotify(dict.copied)); return;
    }
    if (action === "save_collection") { p.onSaveToCollection?.(entry); return; }
    if (action === "save_mock") {
      const spec: HttpRequestSpec = { id: entry.id, name: entry.url, method: entry.method, url: entry.url, params: [], headers: entry.requestHeaders, auth: { type: "none" }, body: { mode: "none" }, assertions: [], timeoutMs: 15000, followRedirects: true };
      p.onSaveAsMock?.(spec, { status: entry.status, statusText: "OK", durationMs: entry.durationMs, sizeBytes: entry.sizeBytes, contentType: entry.contentType || "application/json", finalUrl: entry.url, headers: entry.responseHeaders, body: entry.responseBodyPreview, assertions: [], extractedVars: [] }); return;
    }
    if (action === "sync_cookies") {
      void syncCookiesFromProxyTraffic([entry]).then((r) => onNotify(r.summary)).catch((e) => onNotify(extractErrorMessage(e))); return;
    }
    if (action === "rewrite_rule") handleQuickRule("rewrite", entry);
    else if (action === "map_local") { setMapSeed({ local: entry.url }); setTab("map"); }
    else if (action === "map_remote") { setMapSeed({ remote: entry.url }); setTab("map"); }
    else if (action === "block_host") handleQuickRule("block", entry);
  };

  const tabs: { id: ProxyTab; label: string; badge?: string | number; icon: typeof Activity }[] = [
    { id: "traffic", label: dict.proxyTabTraffic, badge: entries.length, icon: Activity },
    { id: "map", label: (dict as Record<string, string>).proxyTabMap || "Map Local/Remote", icon: GitFork },
    { id: "rewrite", label: dict.proxyTabRewrite, badge: rules.rewriteRules.filter((r) => r.enabled).length, icon: Pencil },
    { id: "script", label: dict.tabScripts, badge: (rules.scriptRules ?? []).filter((r) => r.enabled).length, icon: Code2 },
    { id: "breakpoint", label: dict.proxyTabBreakpoint, badge: bpQueue.length > 0 ? `!${bpQueue.length}` : rules.breakpointRules.filter((r) => r.enabled).length, icon: OctagonAlert },
    { id: "mirror", label: dict.proxyTabMirror, badge: rules.mirrorRules.filter((r) => r.enabled).length, icon: GitFork },
    { id: "gateway", label: dict.proxyTabGateway, badge: rules.gatewayRules.filter((r) => r.enabled).length, icon: ShieldBan },
    { id: "throttle", label: dict.proxyTabThrottle, badge: rules.throttle.enabled ? rules.throttle.profile : undefined, icon: Gauge },
    { id: "reverse", label: dict.proxyTabReverse, badge: revStatuses.filter((s) => s.running).length, icon: Globe },
    { id: "cert", label: dict.proxyTabCert, icon: ShieldCheck },
    { id: "advanced", label: (dict as Record<string, string>).proxyTabAdvanced || "TUN / H3", icon: Wifi },
  ];

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      {!isPro && <ProGateBanner dict={dict} onUnlock={onUnlockPro} />}

      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap text-xs">
          <span className="font-semibold text-slate-200">{dict.proxyTitle}</span>
          <input type="number" min={1024} max={65535} value={port} disabled={status.running} onChange={(e) => setPort(Number(e.target.value) || 8899)} aria-label={dict.proxyPort} className="w-20 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
          <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer"><input type="checkbox" disabled={status.running} checked={mitmEnabled} onChange={(e) => setMitmEnabled(e.target.checked)} className="accent-indigo-500" /><span>HTTPS MITM</span></label>
          <label className="inline-flex items-center gap-1 text-[11px] text-slate-300 cursor-pointer"><input type="checkbox" disabled={status.running} checked={lanEnabled} onChange={(e) => setLanEnabled(e.target.checked)} className="accent-indigo-500" /><Wifi className="w-3 h-3 text-indigo-400" /><span>LAN</span></label>
          <button type="button" onClick={() => void handleToggle()} className={`px-3 py-1 rounded-md font-semibold text-white inline-flex items-center gap-1 cursor-pointer ${status.running ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"}`}>{status.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}<span>{status.running ? dict.stopProxy : dict.startProxy}</span></button>
          <button type="button" onClick={() => void handleToggleSysProxy()} className={`px-2.5 py-1 rounded-md border inline-flex items-center gap-1 cursor-pointer ${status.systemProxyEnabled ? "border-emerald-500/50 bg-emerald-950 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"}`}><Laptop className="w-3.5 h-3.5" /><span>{dict.proxySystemProxy}</span></button>
        </div>
        <div className="flex items-center gap-1.5 flex-wrap text-xs">
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-md border border-slate-700 bg-slate-950"><Search className="w-3.5 h-3.5 text-slate-500" /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={dict.proxyFilter} className="bg-transparent text-slate-100 outline-none w-36" /></div>
          <input ref={harInputRef} type="file" accept=".har,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleImportHar(f); e.target.value = ""; }} />
          <button type="button" onClick={() => harInputRef.current?.click()} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"><Upload className="w-3.5 h-3.5" /><span>{dict.proxyImportHar}</span></button>
          <button type="button" disabled={searchFiltered.length === 0} onClick={() => void saveTextWithDialog(`apiforge-capture-${Date.now()}.har`, exportProxyEntriesToHar(searchFiltered)).then((s) => s && onNotify(fmt(dict.toastSavedFile, { file: s }))).catch((err) => onNotify(extractErrorMessage(err)))} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"><Download className="w-3.5 h-3.5" /><span>{dict.proxyExportHar}</span></button>
          <button type="button" onClick={() => void proxyClearEntries().then((next) => { onStatusChange(next); onEntriesChange([]); setSelectedId(null); setDiffPair(null); }).catch((err) => onNotify(extractErrorMessage(err)))} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-rose-400 inline-flex items-center gap-1 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /><span>{dict.proxyClear}</span></button>
        </div>
      </div>

      <div className="px-2 py-1.5 border-b border-slate-800 bg-slate-950/60 flex items-center gap-1 overflow-x-auto text-xs">
        {tabs.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`px-2.5 py-1 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer border ${active ? "bg-indigo-950 text-indigo-300 border-indigo-500/40 font-semibold" : "text-slate-400 border-transparent hover:text-slate-100 hover:bg-slate-800/50"}`}>
              <Icon className="w-3.5 h-3.5" /><span>{t.label}</span>
              {t.badge !== undefined && t.badge !== 0 && (
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${String(t.badge).startsWith("!") ? "bg-amber-500 text-slate-950 font-bold animate-pulse" : "bg-slate-800 text-slate-300"}`}>{t.badge}</span>
              )}
            </button>
          );
        })}
      </div>

      {tab === "traffic" && (
        <div className="flex-1 flex flex-col min-h-0">
          <ProxySessionsBar dict={dict} currentEntries={visibleEntries} activeSessionName={activeSessionName} onLoadSession={(loaded, name) => { setActiveSessionName(name); setSessionEntries(name ? loaded : null); setSelectedId(null); setDiffPair(null); }} onNotify={onNotify} />
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-[210px_1.05fr_1fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
            <ProxyCaptureTree
              dict={dict}
              entries={visibleEntries}
              proxyPort={status.running ? status.port : port}
              selectedFilter={treeFilter}
              onSelectFilter={setTreeFilter}
              onImportEntries={(imported) => { onEntriesChange([...imported, ...entries]); onNotify(`${dict.proxyImportHar}: ${imported.length}`); }}
            />
            <ProxyTrafficList dict={dict} locale={locale} entries={searchFiltered} selectedId={selected?.id ?? null} bookmarks={bookmarks} onSelect={setSelectedId} onToggleBookmark={(id) => setBookmarks((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; })} onContextAction={handleTrafficContextAction} />
            {diffPair && diffPair.right ? (
              <ProxyDiffView dict={dict} locale={locale} left={diffPair.left} right={diffPair.right} onSwap={() => setDiffPair((prev) => (prev && prev.right ? { left: prev.right, right: prev.left } : prev))} onClose={() => setDiffPair(null)} />
            ) : (
              <ProxyDetailInspector dict={dict} locale={locale} entry={selected} allEntries={visibleEntries} diffPinnedId={diffPair?.left.id ?? null} externalComposeTab={extComposeTab} onExternalComposeHandled={() => setExtComposeTab(null)} onReplay={p.onReplay} onSaveToCollection={p.onSaveToCollection} onSaveAsMock={p.onSaveAsMock} onQuickRule={handleQuickRule} onPinForDiff={handlePinDiff} onNotify={onNotify} />
            )}
          </div>
        </div>
      )}

      {tab === "map" && <ProxyMapRulesTab dict={dict} initialLocalUrl={mapSeed.local} initialRemoteUrl={mapSeed.remote} onNotify={onNotify} />}
      {tab === "rewrite" && <ProxyRewriteTab dict={dict} rules={rules.rewriteRules} onChange={(rewriteRules) => setRules({ ...rules, rewriteRules })} onSave={() => void saveBundle()} />}
      {tab === "script" && <ProxyScriptTab dict={dict} locale={locale} rules={rules.scriptRules ?? []} onChange={(scriptRules) => setRules({ ...rules, scriptRules })} onSave={() => void saveBundle()} />}
      {tab === "mirror" && <ProxyMirrorTab dict={dict} rules={rules.mirrorRules} onChange={(mirrorRules) => setRules({ ...rules, mirrorRules })} onSave={() => void saveBundle()} />}
      {tab === "gateway" && <ProxyGatewayTab dict={dict} rules={rules.gatewayRules} onChange={(gatewayRules) => setRules({ ...rules, gatewayRules })} onSave={() => void saveBundle()} />}
      {tab === "breakpoint" && <ProxyBreakpointTab dict={dict} rules={rules.breakpointRules} pendingCount={bpQueue.length} onChange={(breakpointRules) => setRules({ ...rules, breakpointRules })} onSave={() => void saveBundle()} />}
      {tab === "throttle" && <ProxyThrottleTab dict={dict} config={rules.throttle} onChange={(throttle) => setRules({ ...rules, throttle })} onSave={() => void saveBundle()} />}
      {tab === "reverse" && <ProxyReverseTab dict={dict} rules={rules.reverseProxies} statuses={revStatuses} onChange={(reverseProxies) => setRules({ ...rules, reverseProxies })} onSync={() => void handleSyncReverse()} onNotify={onNotify} />}
      {tab === "cert" && (
        <ProxyCertAndMobileTab
          dict={dict} caInfo={caInfo} proxyPort={status.running ? status.port : port}
          lanEnabled={status.running ? Boolean(status.lanEnabled) : lanEnabled}
          upstreamProxy={rules.upstreamProxy ?? EMPTY_UPSTREAM_PROXY}
          onUpstreamChange={(upstreamProxy) => setRules({ ...rules, upstreamProxy })}
          onSaveUpstream={() => void saveBundle()}
          onInstallCa={async () => { if (!requirePro()) return; try { onNotify(await proxyInstallCa()); } catch (err) { onNotify(extractErrorMessage(err)); } }}
          onRegenerate={async () => { if (!requirePro()) return; setCaInfo(await proxyRegenerateCa()); onNotify(dict.proxyCertRegenDone); }}
          onNotify={onNotify}
        />
      )}
      {tab === "advanced" && (
        <div className="flex-1 overflow-y-auto p-3">
          <ProxyAdvancedNetTab
            dict={dict}
            proxyPort={status.running ? status.port : port}
            lanIp={status.lanIp}
            excludeHosts={[]}
            onNotify={onNotify}
          />
        </div>
      )}

      {bpQueue[0] && (
        <ProxyBreakpointModal dict={dict} event={bpQueue[0]} queueCount={bpQueue.length} onResolve={handleResolveBp} />
      )}
    </div>
  );
}
