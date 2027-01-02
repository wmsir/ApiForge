import {
  ArrowRightLeft, FolderOpen, Globe, HardDrive, Loader2, Play, Plus, RefreshCw, Save, Search, Trash2,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, pickWorkspaceFolder } from "../../services/tauriBridge";
import { proxyGetMapRules, proxySaveMapRules, proxyTestMapRule } from "../../services/v100Bridge";
import type { MapLocalRule, MapRemoteRule, MapRulePreviewResult, ProxyMapBundle } from "../../types/v100";

export interface ProxyMapRulesTabProps {
  dict: I18nDict;
  initialLocalUrl?: string;
  initialRemoteUrl?: string;
  onNotify: (msg: string) => void;
}

type MapSubTab = "local" | "remote";

const HTTP_METHODS = ["", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
const TEST_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
const INP = "px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function parseUrlDraft(rawUrl: string): { pattern: string; label: string; pathPrefix: string } {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    const path = u.pathname || "/";
    const leaf = path.split("/").filter(Boolean).pop() || u.host;
    return { pattern: `*${u.host}${path}*`, label: leaf, pathPrefix: path === "/" ? "" : path };
  } catch {
    const base = trimmed.split("?")[0] || trimmed;
    return { pattern: base.includes("*") ? base : `*${base}*`, label: base.slice(0, 28) || "Rule", pathPrefix: "" };
  }
}

function makeLocalRule(index: number, rawUrl?: string): MapLocalRule {
  const d = rawUrl?.trim() ? parseUrlDraft(rawUrl) : null;
  return {
    id: `ml-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: d ? `Local: ${d.label}` : `Map Local #${index}`,
    enabled: true, urlPattern: d ? d.pattern : "*api.example.com/v1/*", method: "",
    localPath: "", statusCode: 200, contentType: null, headers: [],
  };
}

function makeRemoteRule(index: number, rawUrl?: string): MapRemoteRule {
  const d = rawUrl?.trim() ? parseUrlDraft(rawUrl) : null;
  return {
    id: `mr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: d ? `Remote: ${d.label}` : `Map Remote #${index}`,
    enabled: true, sourcePattern: d ? d.pattern : "*api.prod.example.com/v1/*", method: "",
    targetScheme: "http", targetHost: "127.0.0.1", targetPort: 8080,
    targetPathPrefix: d ? d.pathPrefix : "", preserveQuery: true,
  };
}

function applyOptInt(raw: string, max: number, cb: (val: number | null) => void): void {
  const t = raw.trim();
  if (!t) { cb(null); return; }
  if (/^\d+$/.test(t)) cb(Math.min(max, Number(t)));
}

function clampInt(val: number | null | undefined, min: number, max: number): number | null {
  return val != null && Number.isFinite(val) ? Math.max(min, Math.min(max, Math.floor(val))) : null;
}

export function ProxyMapRulesTab({ dict, initialLocalUrl, initialRemoteUrl, onNotify }: ProxyMapRulesTabProps) {
  const uid = useId();
  const [bundle, setBundle] = useState<ProxyMapBundle>({ mapLocal: [], mapRemote: [] });
  const [subTab, setSubTab] = useState<MapSubTab>(initialRemoteUrl?.trim() && !initialLocalUrl?.trim() ? "remote" : "local");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [testMethod, setTestMethod] = useState<(typeof TEST_METHODS)[number]>("GET");
  const [testUrl, setTestUrl] = useState(initialLocalUrl?.trim() || initialRemoteUrl?.trim() || "https://api.example.com/v1/users");
  const [preview, setPreview] = useState<MapRulePreviewResult | null>(null);

  const loadedRef = useRef(false);
  const appliedLocalRef = useRef("");
  const appliedRemoteRef = useRef("");
  const initLocalRef = useRef(initialLocalUrl?.trim() || "");
  const initRemoteRef = useRef(initialRemoteUrl?.trim() || "");
  const localTabRef = useRef<HTMLButtonElement>(null);
  const remoteTabRef = useRef<HTMLButtonElement>(null);

  initLocalRef.current = initialLocalUrl?.trim() || "";
  initRemoteRef.current = initialRemoteUrl?.trim() || "";

  const prependDrafts = (base: ProxyMapBundle, loc: string, rem: string): ProxyMapBundle => ({
    mapLocal: loc ? [makeLocalRule(base.mapLocal.length + 1, loc), ...base.mapLocal] : base.mapLocal,
    mapRemote: rem ? [makeRemoteRule(base.mapRemote.length + 1, rem), ...base.mapRemote] : base.mapRemote,
  });

  const loadRules = useCallback(async (withDrafts: boolean) => {
    setBusy("load");
    try {
      const loaded = await proxyGetMapRules();
      loadedRef.current = true;
      if (!withDrafts) { setBundle(loaded); setDirty(false); setPreview(null); return; }
      const newLoc = initLocalRef.current && initLocalRef.current !== appliedLocalRef.current ? initLocalRef.current : "";
      const newRem = initRemoteRef.current && initRemoteRef.current !== appliedRemoteRef.current ? initRemoteRef.current : "";
      if (newLoc) appliedLocalRef.current = newLoc;
      if (newRem) appliedRemoteRef.current = newRem;
      setBundle(prependDrafts(loaded, newLoc, newRem));
      setDirty(Boolean(newLoc || newRem));
      if (newLoc) { setSubTab("local"); setTestUrl(newLoc); }
      else if (newRem) { setSubTab("remote"); setTestUrl(newRem); }
    } catch (err) { loadedRef.current = true; onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  }, [onNotify]);

  useEffect(() => { void loadRules(true); }, [loadRules]);

  useEffect(() => {
    if (!loadedRef.current) return;
    const loc = initialLocalUrl?.trim() || "";
    const rem = initialRemoteUrl?.trim() || "";
    const newLoc = loc && loc !== appliedLocalRef.current ? loc : "";
    const newRem = rem && rem !== appliedRemoteRef.current ? rem : "";
    if (!newLoc && !newRem) return;
    if (newLoc) appliedLocalRef.current = newLoc;
    if (newRem) appliedRemoteRef.current = newRem;
    setBundle((p) => prependDrafts(p, newLoc, newRem));
    setDirty(true);
    if (newLoc) { setSubTab("local"); setTestUrl(newLoc); }
    else if (newRem) { setSubTab("remote"); setTestUrl(newRem); }
  }, [initialLocalUrl, initialRemoteUrl]);

  const addLocal = () => { setBundle((p) => ({ ...p, mapLocal: [makeLocalRule(p.mapLocal.length + 1), ...p.mapLocal] })); setSubTab("local"); setDirty(true); };
  const addRemote = () => { setBundle((p) => ({ ...p, mapRemote: [makeRemoteRule(p.mapRemote.length + 1), ...p.mapRemote] })); setSubTab("remote"); setDirty(true); };
  const updateLocal = (id: string, patch: Partial<MapLocalRule>) => { setBundle((p) => ({ ...p, mapLocal: p.mapLocal.map((r) => (r.id === id ? { ...r, ...patch } : r)) })); setDirty(true); };
  const updateRemote = (id: string, patch: Partial<MapRemoteRule>) => { setBundle((p) => ({ ...p, mapRemote: p.mapRemote.map((r) => (r.id === id ? { ...r, ...patch } : r)) })); setDirty(true); };
  const deleteLocal = (id: string) => { setBundle((p) => ({ ...p, mapLocal: p.mapLocal.filter((r) => r.id !== id) })); setDirty(true); };
  const deleteRemote = (id: string) => { setBundle((p) => ({ ...p, mapRemote: p.mapRemote.filter((r) => r.id !== id) })); setDirty(true); };

  const handlePickFolder = async (ruleId: string) => {
    try { const picked = await pickWorkspaceFolder(); if (picked) updateLocal(ruleId, { localPath: picked }); }
    catch (err) { onNotify(extractErrorMessage(err)); }
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy("save");
    try { setBundle(await proxySaveMapRules(bundle)); setDirty(false); onNotify(tr(dict, "proxyMapSaved", "Map rules saved & applied")); }
    catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleTest = async () => {
    const url = testUrl.trim();
    if (busy || !url) return;
    setBusy("test");
    try { setPreview(await proxyTestMapRule(url, testMethod, bundle)); }
    catch (err) { onNotify(extractErrorMessage(err)); }
    finally { setBusy(null); }
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next: MapSubTab = e.key === "Home" ? "local" : e.key === "End" ? "remote" : (subTab === "local" ? "remote" : "local");
    setSubTab(next);
    (next === "local" ? localTabRef : remoteTabRef).current?.focus();
  };

  const activeLocal = bundle.mapLocal.filter((r) => r.enabled).length;
  const activeRemote = bundle.mapRemote.filter((r) => r.enabled).length;
  const isLocalMatch = Boolean(preview?.matched && /local/i.test(preview.kind ?? ""));
  const isRemoteMatch = Boolean(preview?.matched && !isLocalMatch);

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <section className="p-3.5 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <ArrowRightLeft className="w-4 h-4 text-indigo-400" aria-hidden="true" />
            <span>{tr(dict, "proxyMapTitle", "Map Local & Map Remote")}</span>
            <span className="px-2 py-0.5 rounded-full border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 font-mono text-[10px]">{activeLocal + activeRemote}/{bundle.mapLocal.length + bundle.mapRemote.length}</span>
            {dirty && <span className="px-1.5 py-0.5 rounded border border-amber-500/40 bg-amber-950/60 text-amber-300 text-[10px]">{tr(dict, "proxyMapUnsaved", "Unsaved")}</span>}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <button type="button" disabled={busy !== null} onClick={() => void loadRules(false)} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 text-indigo-400 ${busy === "load" ? "animate-spin" : ""}`} aria-hidden="true" /><span>{tr(dict, "proxyMapRefresh", "Refresh")}</span>
            </button>
            <button type="button" disabled={busy !== null} onClick={() => void handleSave()} className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Save className="w-3.5 h-3.5" aria-hidden="true" />}<span>{tr(dict, "proxyMapSaveApply", "Save & Apply")}</span>
            </button>
          </div>
        </div>

        <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/75 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 inline-flex items-center gap-1.5">
            <Search className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" /><span>{tr(dict, "proxyMapTesterTitle", "Live Rule Match Tester")}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            <select value={testMethod} onChange={(e) => setTestMethod(e.target.value as (typeof TEST_METHODS)[number])} aria-label={tr(dict, "proxyMapTestMethod", "Test HTTP method")} className={`${INP} w-24 font-mono`}>
              {TEST_METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}
            </select>
            <input value={testUrl} onChange={(e) => setTestUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void handleTest(); } }} placeholder={tr(dict, "proxyMapTestUrlPh", "https://api.example.com/v1/users")} aria-label={tr(dict, "proxyMapTestUrl", "Test URL")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} flex-1 min-w-52 font-mono`} />
            <button type="button" disabled={busy !== null || !testUrl.trim()} onClick={() => void handleTest()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer">
              {busy === "test" ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <Play className="w-3.5 h-3.5" aria-hidden="true" />}<span>{tr(dict, "proxyMapTestBtn", "Test Match")}</span>
            </button>
          </div>
          {preview && (
            <div role="status" className={`p-2 rounded-md border font-mono text-[11px] flex items-center justify-between gap-2 flex-wrap ${isLocalMatch ? "border-emerald-500/40 bg-emerald-950/35 text-emerald-200" : isRemoteMatch ? "border-sky-500/40 bg-sky-950/35 text-sky-200" : "border-slate-800 bg-slate-950 text-slate-400"}`}>
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${isLocalMatch ? "bg-emerald-500/20 text-emerald-300" : isRemoteMatch ? "bg-sky-500/20 text-sky-300" : "bg-slate-800 text-slate-400"}`}>{isLocalMatch ? tr(dict, "proxyMapKindLocal", "Map Local") : isRemoteMatch ? tr(dict, "proxyMapKindRemote", "Map Remote") : tr(dict, "proxyMapNoMatch", "No Match")}</span>
                {preview.ruleName && <span className="text-slate-200 font-sans font-medium">{preview.ruleName}</span>}
                {preview.target && (<><span className="text-slate-500">→</span><span className="truncate max-w-md font-semibold">{preview.target}</span></>)}
              </div>
              <div className="flex items-center gap-1.5 flex-wrap text-[10px]">
                {preview.statusCode != null && <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-amber-300">HTTP {preview.statusCode}</span>}
                {preview.contentType && <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-indigo-300">{preview.contentType}</span>}
                {preview.detail && <span className="font-sans text-slate-400">{preview.detail}</span>}
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="p-3.5 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-800 pb-2">
          <div role="tablist" aria-label={tr(dict, "proxyMapTabsLabel", "Mapping rule categories")} onKeyDown={handleTabKeyDown} className="flex items-center gap-1">
            {([
              { id: "local" as const, ref: localTabRef, icon: HardDrive, label: tr(dict, "proxyMapTabLocal", "Map Local"), count: `${activeLocal}/${bundle.mapLocal.length}` },
              { id: "remote" as const, ref: remoteTabRef, icon: Globe, label: tr(dict, "proxyMapTabRemote", "Map Remote"), count: `${activeRemote}/${bundle.mapRemote.length}` },
            ]).map((t) => {
              const Icon = t.icon;
              const active = subTab === t.id;
              return (
                <button
                  key={t.id} ref={t.ref} id={`${uid}-tab-${t.id}`} type="button" role="tab"
                  aria-selected={active} tabIndex={active ? 0 : -1} onClick={() => setSubTab(t.id)}
                  className={`px-3 py-1.5 rounded-t-md border-b-2 inline-flex items-center gap-1.5 font-medium cursor-pointer focus-visible:outline-2 focus-visible:outline-indigo-400 ${active ? "border-indigo-400 bg-indigo-950/60 text-indigo-200" : "border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-800/40"}`}
                >
                  <Icon className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" /><span>{t.label}</span>
                  <span className="px-1.5 py-0.5 rounded-full bg-slate-950 border border-slate-800 font-mono text-[10px] text-slate-300">{t.count}</span>
                </button>
              );
            })}
          </div>
          <button type="button" onClick={subTab === "local" ? addLocal : addRemote} className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
            <Plus className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
            <span>{subTab === "local" ? tr(dict, "proxyMapAddLocal", "Add Map Local") : tr(dict, "proxyMapAddRemote", "Add Map Remote")}</span>
          </button>
        </div>

        <div role="tabpanel" aria-labelledby={`${uid}-tab-${subTab}`} className="space-y-2">
          <p className="text-[11px] text-slate-400">
            {subTab === "local"
              ? tr(dict, "proxyMapLocalHint", "Serve a local file or directory directly when requests match the URL pattern.")
              : tr(dict, "proxyMapRemoteHint", "Forward matching requests to another scheme, host, port, or path prefix.")}
          </p>

          {subTab === "local" ? (
            bundle.mapLocal.length === 0 ? (
              <div className="p-6 text-center text-slate-500 border border-dashed border-slate-800 rounded-lg">{tr(dict, "proxyMapLocalEmpty", "No Map Local rules yet. Add a rule to respond with a local file or directory.")}</div>
            ) : (
              <div className="space-y-2">
                {bundle.mapLocal.map((r) => (
                  <div key={r.id} className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <input type="checkbox" checked={r.enabled} onChange={(e) => updateLocal(r.id, { enabled: e.target.checked })} aria-label={tr(dict, "enabled", "Enabled")} className="accent-indigo-500 cursor-pointer" />
                      <input value={r.name} onChange={(e) => updateLocal(r.id, { name: e.target.value })} placeholder={tr(dict, "proxyMapRuleName", "Rule name")} aria-label={tr(dict, "proxyMapRuleName", "Rule name")} className={`${INP} w-36 font-medium`} />
                      <select value={r.method} onChange={(e) => updateLocal(r.id, { method: e.target.value })} aria-label={tr(dict, "proxyMapMethod", "HTTP method")} className={`${INP} w-24 font-mono`}>
                        {HTTP_METHODS.map((m) => <option key={m || "ALL"} value={m} className="bg-slate-900">{m || "ALL"}</option>)}
                      </select>
                      <input value={r.urlPattern} onChange={(e) => updateLocal(r.id, { urlPattern: e.target.value })} placeholder={tr(dict, "proxyMapPatternPh", "*api.example.com/v1/*")} aria-label={tr(dict, "proxyMapUrlPattern", "URL pattern")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} flex-1 min-w-44 font-mono`} />
                      <button type="button" onClick={() => deleteLocal(r.id)} aria-label={tr(dict, "delete", "Delete")} className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap ps-5">
                      <input value={r.localPath} onChange={(e) => updateLocal(r.id, { localPath: e.target.value })} placeholder={tr(dict, "proxyMapLocalPathPh", "/path/to/mock.json or /path/to/dir")} aria-label={tr(dict, "proxyMapLocalPath", "Local file or directory path")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} flex-1 min-w-52 font-mono text-emerald-300`} />
                      <button type="button" onClick={() => void handlePickFolder(r.id)} title={tr(dict, "proxyMapPickFolder", "Pick local folder")} aria-label={tr(dict, "proxyMapPickFolder", "Pick local folder")} className="px-2 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center cursor-pointer"><FolderOpen className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" /></button>
                      <input type="text" inputMode="numeric" value={r.statusCode ?? ""} onChange={(e) => applyOptInt(e.target.value, 599, (v) => updateLocal(r.id, { statusCode: v }))} onBlur={() => updateLocal(r.id, { statusCode: clampInt(r.statusCode, 100, 599) })} placeholder={tr(dict, "proxyMapStatusPh", "200")} aria-label={tr(dict, "proxyMapStatusCode", "Status code override")} className={`${INP} w-20 font-mono`} />
                      <input value={r.contentType ?? ""} onChange={(e) => updateLocal(r.id, { contentType: e.target.value || null })} placeholder={tr(dict, "proxyMapContentTypePh", "application/json")} aria-label={tr(dict, "proxyMapContentType", "Content-Type override")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} w-40 font-mono`} />
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : bundle.mapRemote.length === 0 ? (
            <div className="p-6 text-center text-slate-500 border border-dashed border-slate-800 rounded-lg">{tr(dict, "proxyMapRemoteEmpty", "No Map Remote rules yet. Add a rule to route matching URLs to another target server.")}</div>
          ) : (
            <div className="space-y-2">
              {bundle.mapRemote.map((r) => (
                <div key={r.id} className="p-2.5 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <input type="checkbox" checked={r.enabled} onChange={(e) => updateRemote(r.id, { enabled: e.target.checked })} aria-label={tr(dict, "enabled", "Enabled")} className="accent-indigo-500 cursor-pointer" />
                    <input value={r.name} onChange={(e) => updateRemote(r.id, { name: e.target.value })} placeholder={tr(dict, "proxyMapRuleName", "Rule name")} aria-label={tr(dict, "proxyMapRuleName", "Rule name")} className={`${INP} w-36 font-medium`} />
                    <select value={r.method} onChange={(e) => updateRemote(r.id, { method: e.target.value })} aria-label={tr(dict, "proxyMapMethod", "HTTP method")} className={`${INP} w-24 font-mono`}>
                      {HTTP_METHODS.map((m) => <option key={m || "ALL"} value={m} className="bg-slate-900">{m || "ALL"}</option>)}
                    </select>
                    <input value={r.sourcePattern} onChange={(e) => updateRemote(r.id, { sourcePattern: e.target.value })} placeholder={tr(dict, "proxyMapSourcePatternPh", "*api.prod.example.com/v1/*")} aria-label={tr(dict, "proxyMapSourcePattern", "Source URL pattern")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} flex-1 min-w-44 font-mono`} />
                    <button type="button" onClick={() => deleteRemote(r.id)} aria-label={tr(dict, "delete", "Delete")} className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"><Trash2 className="w-3.5 h-3.5" aria-hidden="true" /></button>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap ps-5">
                    <span className="text-slate-500">→</span>
                    <select value={r.targetScheme || "http"} onChange={(e) => updateRemote(r.id, { targetScheme: e.target.value })} aria-label={tr(dict, "proxyMapTargetScheme", "Target scheme")} className={`${INP} w-20 font-mono text-sky-300`}>
                      <option value="http" className="bg-slate-900">http</option>
                      <option value="https" className="bg-slate-900">https</option>
                    </select>
                    <input value={r.targetHost} onChange={(e) => updateRemote(r.id, { targetHost: e.target.value })} placeholder={tr(dict, "proxyMapTargetHostPh", "127.0.0.1")} aria-label={tr(dict, "proxyMapTargetHost", "Target host")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} flex-1 min-w-36 font-mono text-sky-300`} />
                    <input type="text" inputMode="numeric" value={r.targetPort ?? ""} onChange={(e) => applyOptInt(e.target.value, 65535, (v) => updateRemote(r.id, { targetPort: v }))} onBlur={() => updateRemote(r.id, { targetPort: clampInt(r.targetPort, 1, 65535) })} placeholder={tr(dict, "proxyMapTargetPortPh", "8080")} aria-label={tr(dict, "proxyMapTargetPort", "Target port")} className={`${INP} w-20 font-mono`} />
                    <input value={r.targetPathPrefix} onChange={(e) => updateRemote(r.id, { targetPathPrefix: e.target.value })} placeholder={tr(dict, "proxyMapTargetPathPh", "/v1")} aria-label={tr(dict, "proxyMapTargetPath", "Target path prefix")} autoCorrect="off" autoCapitalize="none" spellCheck={false} className={`${INP} w-36 font-mono`} />
                    <label className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-md border border-slate-800 bg-slate-950 text-slate-300 cursor-pointer select-none">
                      <input type="checkbox" checked={r.preserveQuery} onChange={(e) => updateRemote(r.id, { preserveQuery: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
                      <span>{tr(dict, "proxyMapPreserveQuery", "Preserve Query")}</span>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
