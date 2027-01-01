import {
  AlertTriangle, CheckCircle2, Cookie, FileCode2, FolderSearch, Globe, Loader2, Upload,
} from "lucide-react";
import { useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { importBrowserCookies } from "../../services/v080Bridge";
import type { StoredCookie } from "../../types/api";
import type { BrowserCookieImportResult, BrowserCookieSource } from "../../types/v080";

export interface BrowserCookieImportCardProps {
  dict: I18nDict;
  onImportedCookies: (cookies: StoredCookie[]) => void;
  onNotify?: (msg: string) => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;

const INP =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

interface SourceOption {
  id: BrowserCookieSource;
  labelKey: string;
  fallbackLabel: string;
  placeholder: string;
}

const SOURCES: readonly SourceOption[] = [
  {
    id: "netscape",
    labelKey: "cookieSrcNetscape",
    fallbackLabel: "Netscape cookies.txt",
    placeholder: "# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t1893456000\tsession_id\tabc123",
  },
  {
    id: "json",
    labelKey: "cookieSrcJson",
    fallbackLabel: "Chrome / Edge JSON",
    placeholder: '[{"name":"session_id","value":"abc123","domain":".example.com","path":"/","secure":true}]',
  },
  {
    id: "header",
    labelKey: "cookieSrcHeader",
    fallbackLabel: "Raw Cookie Header",
    placeholder: "Cookie: session_id=abc123; csrf_token=xyz789",
  },
  {
    id: "firefox_sqlite",
    labelKey: "cookieSrcFirefox",
    fallbackLabel: "Local Firefox Profile (cookies.sqlite)",
    placeholder: "",
  },
];

export function BrowserCookieImportCard({
  dict,
  onImportedCookies,
  onNotify,
}: BrowserCookieImportCardProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [source, setSource] = useState<BrowserCookieSource>("netscape");
  const [content, setContent] = useState("");
  const [domainFilter, setDomainFilter] = useState("");
  const [profilePath, setProfilePath] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BrowserCookieImportResult | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const activeSource = SOURCES.find((s) => s.id === source) ?? SOURCES[0]!;
  const isFirefox = source === "firefox_sqlite";
  const canImport = !busy && (isFirefox || content.trim().length > 0);

  const handleFileLoad = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setContent(text);
      if (file.name.toLowerCase().endsWith(".json")) setSource("json");
      else if (file.name.toLowerCase().endsWith(".txt")) setSource("netscape");
      setErrMsg(null);
    } catch (err) {
      setErrMsg(extractErrorMessage(err));
    }
  };

  const handleImport = async () => {
    if (!canImport) return;
    setBusy(true);
    setErrMsg(null);
    setResult(null);
    try {
      const res = await importBrowserCookies({
        source,
        content: isFirefox ? "" : content,
        domainFilter: domainFilter.trim() || null,
        profilePath: isFirefox ? profilePath.trim() || null : null,
      });
      setResult(res);
      if (res.ok) {
        if (res.cookies.length > 0) {
          onImportedCookies(res.cookies);
        }
        onNotify?.(
          res.summary ||
            tr(dict, "cookieImportDone", `Imported ${res.importedCount} cookies (${res.skippedCount} skipped)`)
        );
      } else {
        const msg = res.error || res.summary || tr(dict, "cookieImportFailed", "Cookie import failed");
        setErrMsg(msg);
        onNotify?.(msg);
      }
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify?.(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 font-semibold text-slate-100">
          <Globe className="w-3.5 h-3.5 text-amber-400" />
          <span>{tr(dict, "cookieImportCardTitle", "Browser Cookie Sync")}</span>
        </div>
        {!isFirefox && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".txt,.json,.cookies"
              className="hidden"
              onChange={(e) => {
                void handleFileLoad(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="px-2 py-1 rounded border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 text-[11px] cursor-pointer"
            >
              <Upload className="w-3 h-3 text-indigo-400" />
              <span>{tr(dict, "cookieImportLoadFile", "Load File")}</span>
            </button>
          </>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {SOURCES.map((opt) => (
          <button
            key={opt.id}
            type="button"
            disabled={busy}
            onClick={() => {
              setSource(opt.id);
              setErrMsg(null);
            }}
            className={`px-2 py-1.5 rounded-md border text-[11px] font-medium text-start truncate cursor-pointer ${
              source === opt.id
                ? "border-indigo-500 bg-indigo-950/80 text-indigo-200"
                : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200 hover:border-slate-700"
            }`}
            title={tr(dict, opt.labelKey, opt.fallbackLabel)}
          >
            {tr(dict, opt.labelKey, opt.fallbackLabel)}
          </button>
        ))}
      </div>

      {isFirefox ? (
        <div className="space-y-1.5">
          <label className="block space-y-1">
            <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
              <FolderSearch className="w-3 h-3 text-indigo-400" />
              <span>{tr(dict, "cookieFirefoxPathLabel", "Firefox Profile Path (optional, auto-detect if blank)")}</span>
            </span>
            <input
              value={profilePath}
              onChange={(e) => setProfilePath(e.target.value)}
              placeholder="C:\\Users\\...\\Mozilla\\Firefox\\Profiles\\xxxx.default-release\\cookies.sqlite"
              className={INP}
            />
          </label>
          <div className="text-[11px] text-slate-500">
            {tr(
              dict,
              "cookieFirefoxHint",
              "Reads a temporary read-only snapshot of cookies.sqlite so an active browser session is never locked."
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
            <FileCode2 className="w-3 h-3 text-indigo-400" />
            <span>{tr(dict, "cookiePastePayload", "Cookie Payload")}</span>
          </span>
          <textarea
            rows={4}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={activeSource.placeholder}
            className="w-full p-2 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        </div>
      )}

      <div className="flex items-end justify-between gap-2 flex-wrap">
        <label className="flex-1 min-w-[180px] space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "cookieDomainFilter", "Domain Filter (optional)")}
          </span>
          <input
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            placeholder="api.example.com"
            className={INP}
          />
        </label>
        <button
          type="button"
          disabled={!canImport}
          onClick={() => void handleImport()}
          className="px-3.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cookie className="w-3.5 h-3.5" />}
          <span>{busy ? tr(dict, "cookieImporting", "Importing...") : tr(dict, "cookieImportBtn", "Import Cookies")}</span>
        </button>
      </div>

      {errMsg && (
        <div className="px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 text-[11px] font-mono break-all">
          {errMsg}
        </div>
      )}

      {result && result.ok && (
        <div className="px-2.5 py-2 rounded-lg border border-emerald-500/35 bg-emerald-950/35 space-y-1">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{result.summary}</span>
            </span>
            <div className="flex items-center gap-1.5 font-mono text-[10px]">
              <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">
                +{result.importedCount} {tr(dict, "cookieImportedCount", "imported")}
              </span>
              <span className="px-1.5 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-700">
                {result.skippedCount} {tr(dict, "cookieSkippedCount", "skipped")}
              </span>
            </div>
          </div>
          {result.warnings.length > 0 && (
            <div className="space-y-0.5 pt-1 border-t border-emerald-500/20">
              {result.warnings.map((w, idx) => (
                <div key={idx} className="text-[11px] text-amber-300 inline-flex items-start gap-1">
                  <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
