import {
  AppWindow, Check, Compass, FileUp, FolderTree, Globe, Layers, Loader2,
  Play, Smartphone, Terminal, Upload, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { captureImportSession, launchIsolatedProxyBrowser } from "../../services/v050Bridge";
import { captureImportBinary, proxyProcessIcons } from "../../services/v060Bridge";
import type { ProxyTrafficEntry } from "../../types/api";
import type { BrowserLaunchResult } from "../../types/v050";
import type { ProcessIconInfo } from "../../types/v060";

export interface ProxyCaptureFilter {
  kind: "all" | "app" | "domain";
  value: string;
}

export interface ProxyCaptureTreeProps {
  dict: I18nDict;
  entries: ProxyTrafficEntry[];
  proxyPort: number;
  selectedFilter: ProxyCaptureFilter;
  onSelectFilter: (next: ProxyCaptureFilter) => void;
  onImportEntries: (entries: ProxyTrafficEntry[]) => void;
}

const IMPORT_FORMATS = ["auto", "har", "charles", "fiddler", "proxyman"] as const;
const BROWSERS = [
  { id: "auto", label: "Auto" },
  { id: "chrome", label: "Chrome" },
  { id: "edge", label: "Edge" },
  { id: "firefox", label: "Firefox" },
] as const;

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function extractHostAndPath(entry: ProxyTrafficEntry): { host: string; path: string } {
  try {
    const u = new URL(entry.url);
    return { host: entry.host || u.host || "unknown", path: u.pathname || "/" };
  } catch {
    return { host: entry.host || entry.url.split("/")[0] || "unknown", path: "/" };
  }
}

function appCategoryIcon(name: string): typeof AppWindow {
  const low = name.toLowerCase();
  if (/(chrome|edge|firefox|safari|brave|opera|browser)/.test(low)) return Globe;
  if (/(curl|node|python|java|go|cli|pwsh|bash|zsh|terminal|wget|httpie)/.test(low)) return Terminal;
  if (/(android|ios|iphone|ipad|harmony|mobile|emulator|adb|simulator)/.test(low)) return Smartphone;
  return AppWindow;
}

export function ProxyCaptureTree({
  dict, entries, proxyPort, selectedFilter, onSelectFilter, onImportEntries,
}: ProxyCaptureTreeProps) {
  const [treeMode, setTreeMode] = useState<"app" | "domain">("app");
  const [browser, setBrowser] = useState<string>("chrome");
  const [launchBusy, setLaunchBusy] = useState(false);
  const [launchInfo, setLaunchInfo] = useState<BrowserLaunchResult | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [importFormat, setImportFormat] = useState<string>("auto");
  const [importText, setImportText] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [iconMap, setIconMap] = useState<Record<string, ProcessIconInfo>>({});
  const fileRef = useRef<HTMLInputElement>(null);

  const appGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) {
      const key = e.processName?.trim() || tr(dict, "proxyTreeUnknownApp", "Unknown App");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [entries, dict]);

  const appNamesKey = useMemo(() => appGroups.map(([name]) => name).join("\u0000"), [appGroups]);

  useEffect(() => {
    const names = appNamesKey ? appNamesKey.split("\u0000") : [];
    if (names.length === 0) return;
    let alive = true;
    void proxyProcessIcons(names).then((items) => {
      if (!alive) return;
      const next: Record<string, ProcessIconInfo> = {};
      for (const item of items) next[item.processName] = item;
      setIconMap((prev) => ({ ...prev, ...next }));
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [appNamesKey]);

  const domainGroups = useMemo(() => {
    const map = new Map<string, { count: number; paths: Set<string> }>();
    for (const e of entries) {
      const { host, path } = extractHostAndPath(e);
      const cur = map.get(host) ?? { count: 0, paths: new Set<string>() };
      cur.count += 1;
      cur.paths.add(path);
      map.set(host, cur);
    }
    return Array.from(map.entries())
      .map(([host, info]) => ({ host, count: info.count, pathCount: info.paths.size }))
      .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  }, [entries]);

  const handleLaunchBrowser = async () => {
    if (launchBusy) return;
    setLaunchBusy(true);
    setErrorMsg(null);
    try {
      const res = await launchIsolatedProxyBrowser({
        proxyPort: proxyPort || 8899,
        browser,
        startUrl: "",
        ignoreCertErrors: true,
      });
      setLaunchInfo(res);
      if (!res.ok && res.error) setErrorMsg(res.error);
    } catch (err) {
      setErrorMsg(extractErrorMessage(err));
    } finally {
      setLaunchBusy(false);
    }
  };

  const runBinaryImport = async (file: File, fmt = importFormat) => {
    if (importBusy) return;
    setImportBusy(true);
    setErrorMsg(null);
    setImportNotice(null);
    try {
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = typeof reader.result === "string" ? reader.result : "";
          const comma = dataUrl.indexOf(",");
          resolve(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
        };
        reader.onerror = () => reject(new Error("Failed to read binary capture file"));
        reader.readAsDataURL(file);
      });
      const res = await captureImportBinary(fmt, file.name, b64);
      if (res.entries.length > 0) {
        onImportEntries(res.entries);
        setImportNotice(`${res.importedCount} (${res.detectedFormat})`);
        setImportText("");
        setShowImport(false);
      } else {
        setErrorMsg(res.warnings[0] || tr(dict, "proxyImportEmpty", "No traffic entries found in session."));
      }
    } catch (err) {
      setErrorMsg(extractErrorMessage(err));
    } finally {
      setImportBusy(false);
    }
  };

  const handleFilePick = (file: File) => {
    const lower = file.name.toLowerCase();
    if (lower.endsWith(".saz") || lower.endsWith(".chls")) {
      void runBinaryImport(file, importFormat);
    } else {
      void file.text().then((txt) => runImport(txt, importFormat));
    }
  };
  const runImport = async (raw: string, fmt = importFormat) => {
    if (!raw.trim() || importBusy) return;
    setImportBusy(true);
    setErrorMsg(null);
    setImportNotice(null);
    try {
      const res = await captureImportSession(fmt, raw);
      if (res.entries.length > 0) {
        onImportEntries(res.entries);
        setImportNotice(`${res.importedCount} (${res.detectedFormat})`);
        setImportText("");
        setShowImport(false);
      } else {
        setErrorMsg(res.warnings[0] || tr(dict, "proxyImportEmpty", "No traffic entries found in session."));
      }
    } catch (err) {
      setErrorMsg(extractErrorMessage(err));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-slate-950/70 border-r border-slate-800 text-xs select-none">
      <div className="p-2 border-b border-slate-800 space-y-2">
        <div className="grid grid-cols-2 gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800">
          {([
            { id: "app" as const, label: tr(dict, "proxyTreeApps", "Apps"), icon: AppWindow },
            { id: "domain" as const, label: tr(dict, "proxyTreeDomains", "Domains"), icon: FolderTree },
          ]).map((t) => {
            const Icon = t.icon;
            return (
              <button key={t.id} type="button" onClick={() => setTreeMode(t.id)} className={`px-2 py-1 rounded-md text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer ${treeMode === t.id ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"}`}>
                <Icon className="w-3.5 h-3.5" /><span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1">
          <select value={browser} onChange={(e) => setBrowser(e.target.value)} aria-label={tr(dict, "proxyBrowserSelect", "Isolated Browser")} className="px-1.5 py-1 text-[11px] rounded border border-slate-700 bg-slate-900 text-slate-200 outline-none focus:border-indigo-500">
            {BROWSERS.map((b) => <option key={b.id} value={b.id} className="bg-slate-900">{b.label}</option>)}
          </select>
          <button type="button" disabled={launchBusy} onClick={() => void handleLaunchBrowser()} title={tr(dict, "proxyLaunchBrowser", "Launch Isolated Browser")} className="flex-1 px-2 py-1 rounded border border-indigo-500/40 bg-indigo-950/70 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer truncate">
            {launchBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Compass className="w-3 h-3 shrink-0" />}
            <span className="truncate">{tr(dict, "proxyLaunchBrowserShort", "Browser")}</span>
          </button>
          <button type="button" onClick={() => setShowImport((v) => !v)} title={tr(dict, "proxyImportSession", "Import Session")} className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-300 text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0">
            <FileUp className="w-3 h-3" /><span>{tr(dict, "proxyImportBtn", "Import")}</span>
          </button>
        </div>

        {launchInfo && (
          <div className={`px-2 py-1 rounded border text-[10px] font-mono truncate ${launchInfo.ok ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300" : "border-amber-500/40 bg-amber-950/40 text-amber-300"}`} title={launchInfo.summary}>
            {launchInfo.ok ? `${launchInfo.browser}${launchInfo.pid ? ` #${launchInfo.pid}` : ""}` : launchInfo.summary}
          </div>
        )}
        {importNotice && (
          <div className="px-2 py-1 rounded border border-emerald-500/40 bg-emerald-950/40 text-emerald-300 text-[10px] inline-flex items-center gap-1 w-full">
            <Check className="w-3 h-3 shrink-0" /><span className="truncate">{tr(dict, "proxyImportedToast", "Imported")}: {importNotice}</span>
          </div>
        )}
        {errorMsg && <div className="px-2 py-1 rounded border border-rose-500/40 bg-rose-950/50 text-rose-300 text-[10px] break-all">{errorMsg}</div>}
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        <button
          type="button"
          onClick={() => onSelectFilter({ kind: "all", value: "" })}
          className={`w-full px-2 py-1.5 rounded-md flex items-center gap-1.5 text-left cursor-pointer ${selectedFilter.kind === "all" ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40 font-semibold" : "text-slate-300 hover:bg-slate-900 border border-transparent"}`}
        >
          <Layers className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="truncate flex-1">{tr(dict, "proxyTreeAll", "All Traffic")}</span>
          <span className="px-1.5 py-0.2 rounded bg-slate-900 font-mono text-[10px] text-slate-400">{entries.length}</span>
        </button>

        {treeMode === "app" ? (
          appGroups.length === 0 ? (
            <div className="p-3 text-center text-[11px] text-slate-500">{tr(dict, "proxyTreeNoApps", "No captured apps yet")}</div>
          ) : (
            appGroups.map(([name, count]) => {
              const Icon = appCategoryIcon(name);
              const meta = iconMap[name];
              const active = selectedFilter.kind === "app" && selectedFilter.value === name;
              const tooltip = meta?.executablePath ? `${meta.displayName || name} — ${meta.executablePath}` : (meta?.displayName || name);
              return (
                <button key={name} type="button" title={tooltip} onClick={() => onSelectFilter({ kind: "app", value: name })} className={`w-full px-2 py-1.5 rounded-md flex items-center gap-1.5 text-left cursor-pointer ${active ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40 font-semibold" : "text-slate-300 hover:bg-slate-900 border border-transparent"}`}>
                  {meta?.badgeSvgDataUri ? (
                    <img src={meta.badgeSvgDataUri} alt={meta.displayName || name} className="w-4 h-4 rounded shrink-0" />
                  ) : (
                    <Icon className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  )}
                  <span className="truncate flex-1 font-mono text-[11px]">{meta?.displayName || name}</span>
                  <span className="px-1.5 py-0.2 rounded bg-slate-900 font-mono text-[10px] text-slate-400">{count}</span>
                </button>
              );
            })
          )
        ) : (
          domainGroups.length === 0 ? (
            <div className="p-3 text-center text-[11px] text-slate-500">{tr(dict, "proxyTreeNoDomains", "No captured domains yet")}</div>
          ) : (
            domainGroups.map((g) => {
              const active = selectedFilter.kind === "domain" && selectedFilter.value === g.host;
              return (
                <button key={g.host} type="button" onClick={() => onSelectFilter({ kind: "domain", value: g.host })} className={`w-full px-2 py-1.5 rounded-md flex items-center gap-1.5 text-left cursor-pointer ${active ? "bg-indigo-950 text-indigo-200 border border-indigo-500/40 font-semibold" : "text-slate-300 hover:bg-slate-900 border border-transparent"}`}>
                  <Globe className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate flex-1 font-mono text-[11px]" title={g.host}>{g.host}</span>
                  <span className="font-mono text-[9px] text-slate-500 shrink-0">{g.pathCount}p</span>
                  <span className="px-1.5 py-0.2 rounded bg-slate-900 font-mono text-[10px] text-slate-400 shrink-0">{g.count}</span>
                </button>
              );
            })
          )
        )}
      </div>

      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) setShowImport(false); }}>
          <div role="dialog" aria-modal="true" className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden text-xs">
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-slate-100"><FileUp className="w-4 h-4 text-indigo-400" /><span>{tr(dict, "proxyImportSessionTitle", "Import Capture Session (HAR / Charles / Fiddler / Proxyman)")}</span></div>
              <button type="button" onClick={() => setShowImport(false)} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1">
                  {IMPORT_FORMATS.map((f) => (
                    <button key={f} type="button" onClick={() => setImportFormat(f)} className={`px-2 py-1 rounded border font-mono uppercase text-[10px] cursor-pointer ${importFormat === f ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-400 border-slate-700 hover:text-slate-200"}`}>{f}</button>
                  ))}
                </div>
                <input ref={fileRef} type="file" accept=".har,.json,.chlsj,.chls,.saz,.xml,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFilePick(f); e.target.value = ""; }} />
                <button type="button" disabled={importBusy} onClick={() => fileRef.current?.click()} className="px-2.5 py-1 rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /><span>{tr(dict, "proxyImportPickFile", "Choose File")}</span>
                </button>
              </div>
              <textarea rows={7} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={tr(dict, "proxyImportPastePh", "Or paste HAR JSON, Charles (.chlsj / .xml), Fiddler, or Proxyman export here...")} className="w-full p-2.5 font-mono text-[11px] rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-y" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowImport(false)} className="px-3 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:text-slate-100 cursor-pointer">{dict.cancel}</button>
                <button type="button" disabled={importBusy || !importText.trim()} onClick={() => void runImport(importText, importFormat)} className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                  {importBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}<span>{tr(dict, "proxyImportRunBtn", "Import Entries")}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
