import { CloudDownload, FileCode2, FolderOpen, Globe, Loader2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, sendHttpRequest } from "../../services/tauriBridge";
import { wsdlParseCollection } from "../../services/v060Bridge";
import type { CollectionFile } from "../../types/api";
import type { WsdlParseResult } from "../../types/v060";
import { isBrunoText, parseBrunoToCollection } from "../../utils/brunoFormat";
import { SpecAutoSyncCard } from "./SpecAutoSyncCard";

interface ImportModalProps {
  dict: I18nDict;
  initialContent?: string;
  activeCollection?: CollectionFile | null;
  onImportCurl: (cmd: string) => Promise<void>;
  onImportSpec: (raw: string) => Promise<void>;
  onMergedCollection?: (col: CollectionFile) => Promise<void>;
  onNotify?: (msg: string) => void;
  onClose: () => void;
}

const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function ImportModal({ dict, initialContent = "", activeCollection = null, onImportCurl, onImportSpec, onMergedCollection, onNotify, onClose }: ImportModalProps) {
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<"standard" | "wsdl" | "sync">("standard");
  const [raw, setRaw] = useState(initialContent);
  const [specUrl, setSpecUrl] = useState("");
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wsdlPreview, setWsdlPreview] = useState<WsdlParseResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialContent) {
      setRaw(initialContent);
      setError(null);
    }
  }, [initialContent]);

  const run = async (fn: () => Promise<void>) => {
    if (!raw.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const text = await file.text();
      setRaw(text);
      if (/\.wsdl$/i.test(file.name)) { setMode("wsdl"); setWsdlPreview(null); }
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleFetchUrl = async () => {
    const target = specUrl.trim();
    if (!target) return;
    setFetchingUrl(true);
    setError(null);
    try {
      const resp = await sendHttpRequest(
        {
          id: `import-fetch-${Date.now()}`, name: "Import Fetch", method: "GET", url: target, params: [],
          headers: [{ key: "Accept", value: "application/json, application/yaml, application/xml, text/xml, text/plain, */*", enabled: true }],
          auth: { type: "none" }, body: { mode: "none" }, assertions: [],
          timeoutMs: 20000, followRedirects: true, verifyTls: true, useCookieJar: false,
        },
        []
      );
      if (resp.status >= 400) setError(`HTTP ${resp.status} ${resp.statusText}`);
      else { setRaw(resp.body); setWsdlPreview(null); }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setFetchingUrl(false);
    }
  };

  const handleParseWsdl = async () => {
    if (!raw.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = await wsdlParseCollection(raw);
      setWsdlPreview(parsed);
      if (!parsed.ok) setError(parsed.warnings.join("; ") || tr(dict, "importWsdlParseErr", "Failed to parse WSDL document"));
    } catch (err) {
      setError(extractErrorMessage(err));
      setWsdlPreview(null);
    } finally {
      setBusy(false);
    }
  };

  const handleImportWsdl = async () => {
    if (!raw.trim()) return;
    await run(async () => {
      const parsed = wsdlPreview && wsdlPreview.ok ? wsdlPreview : await wsdlParseCollection(raw);
      if (!parsed.ok) throw new Error(parsed.warnings.join("; ") || "Invalid WSDL 1.1 document");
      await onImportSpec(JSON.stringify(parsed.collection));
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ backgroundColor: "var(--af-backdrop)" }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <h3 id={titleId} className="text-sm font-semibold text-slate-100">{dict.importTitle}</h3>
          <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 pt-3 flex items-center gap-1.5 border-b border-slate-800 pb-2 text-xs">
          <button type="button" onClick={() => { setMode("standard"); setError(null); }} className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${mode === "standard" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200 bg-slate-950 border border-slate-800"}`}>
            {tr(dict, "importTabStandard", "OpenAPI / cURL / HAR")}
          </button>
          <button type="button" onClick={() => { setMode("wsdl"); setError(null); }} className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer ${mode === "wsdl" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200 bg-slate-950 border border-slate-800"}`}>
            <FileCode2 className="w-3.5 h-3.5" /><span>{tr(dict, "importTabWsdl", "SOAP / WSDL 1.1")}</span>
          </button>
          <button type="button" onClick={() => { setMode("sync"); setError(null); }} className={`px-2.5 py-1 rounded-md font-medium inline-flex items-center gap-1.5 cursor-pointer ${mode === "sync" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-200 bg-slate-950 border border-slate-800"}`}>
            <CloudDownload className="w-3.5 h-3.5" /><span>{tr(dict, "specSyncTab", "Remote Auto-Sync")}</span>
          </button>
        </div>

        {mode === "sync" ? (
          <div className="p-4">
            <SpecAutoSyncCard
              dict={dict}
              activeCol={activeCollection}
              onMergedCollection={(col) => { void onMergedCollection?.(col); }}
              onNotify={onNotify}
            />
          </div>
        ) : (
        <div className="p-4 space-y-3">
          <input ref={fileInputRef} type="file" accept=".json,.yaml,.yml,.har,.http,.rest,.wsdl,.xml,.bru,.txt" onChange={(e) => { const file = e.target.files?.[0]; void handleFileChange(file); e.target.value = ""; }} className="hidden" />
          <div className="flex items-center gap-2">
            <div className="flex-1 flex items-center gap-2 px-2.5 h-8 rounded-md border border-slate-700 bg-slate-950 focus-within:border-indigo-500">
              <Globe className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <input value={specUrl} onChange={(e) => setSpecUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void handleFetchUrl(); }} placeholder={mode === "wsdl" ? tr(dict, "importWsdlUrlPlaceholder", "https://example.org/service?wsdl") : dict.importUrlPlaceholder} aria-label={dict.importFetchUrl} className="flex-1 bg-transparent text-xs font-mono text-slate-100 outline-none" />
            </div>
            <button type="button" disabled={fetchingUrl || !specUrl.trim()} onClick={() => void handleFetchUrl()} className="h-8 px-3 text-xs rounded-md border border-indigo-500/50 bg-indigo-950 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 cursor-pointer shrink-0">
              {fetchingUrl ? dict.sending : dict.importFetchUrl}
            </button>
          </div>
          <textarea
            value={raw}
            onChange={(e) => { setRaw(e.target.value); setWsdlPreview(null); if (error) setError(null); }}
            rows={mode === "wsdl" && wsdlPreview ? 7 : 11}
            placeholder={mode === "wsdl" ? tr(dict, "importWsdlPlaceholder", "Paste WSDL 1.1 XML document (<definitions ...>) or fetch ?wsdl URL above...") : dict.importPlaceholder}
            aria-label={dict.importTitle}
            className="w-full p-3 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />

          {mode === "wsdl" && wsdlPreview && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold text-indigo-300">{wsdlPreview.serviceName}</span>
                <span className="font-mono text-[10px] text-slate-400 truncate">{wsdlPreview.endpoint}</span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-950 border border-emerald-500/40 text-emerald-300 font-mono text-[10px]">{wsdlPreview.operations.length} {tr(dict, "importWsdlOpsCount", "operations")}</span>
              </div>
              <div className="max-h-32 overflow-y-auto divide-y divide-slate-800/70 font-mono text-[11px]">
                {wsdlPreview.operations.map((op) => (
                  <div key={op.name} className="py-1 flex items-center justify-between gap-2">
                    <span className="text-slate-100 font-semibold shrink-0">{op.name}</span>
                    <span className="text-slate-400 truncate text-[10px]" title={op.soapAction}>{op.soapAction || op.endpoint}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && <div role="alert" className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono break-all">{error}</div>}

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button type="button" onClick={() => fileInputRef.current?.click()} className="px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 hover:text-indigo-400 inline-flex items-center gap-1.5 cursor-pointer">
              <FolderOpen className="w-3.5 h-3.5 text-indigo-400" /><span>{dict.importFromFile}</span>
            </button>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer">{dict.cancel}</button>
              {mode === "standard" ? (
                <>
                  <button type="button" disabled={busy || !raw.trim()} onClick={() => void run(() => onImportCurl(raw))} className="px-3 py-1.5 text-xs rounded-md border border-indigo-500/50 bg-indigo-950 text-indigo-300 font-semibold disabled:opacity-40 cursor-pointer">{dict.importAsCurl}</button>
                  <button type="button" disabled={busy || !raw.trim()} onClick={() => void run(async () => {
                    if (isBrunoText(raw)) {
                      const col = parseBrunoToCollection(raw);
                      if (onMergedCollection) { await onMergedCollection(col); return; }
                      await onImportSpec(JSON.stringify(col));
                      return;
                    }
                    await onImportSpec(raw);
                  })} className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold disabled:opacity-40 cursor-pointer">{dict.importAsSpec}</button>
                </>
              ) : (
                <>
                  <button type="button" disabled={busy || !raw.trim()} onClick={() => void handleParseWsdl()} className="px-3 py-1.5 text-xs rounded-md border border-indigo-500/50 bg-indigo-950 text-indigo-300 font-semibold disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
                    {busy && <Loader2 className="w-3 h-3 animate-spin" />}<span>{tr(dict, "importWsdlPreviewBtn", "Preview WSDL")}</span>
                  </button>
                  <button type="button" disabled={busy || !raw.trim()} onClick={() => void handleImportWsdl()} className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold disabled:opacity-40 cursor-pointer">{tr(dict, "importWsdlImportBtn", "Import SOAP Collection")}</button>
                </>
              )}
            </div>
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
