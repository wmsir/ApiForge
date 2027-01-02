import { Check, Copy, Download, FileOutput, GitCompare, Radio, ShieldCheck, Square, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import * as api from "../../services/tauriBridge";
import { lanShareStart, lanShareStatus, lanShareStop } from "../../services/v030Bridge";
import type { CollectionFile, ExportFormat, ExportSpecResult } from "../../types/api";
import type { LanShareStatus } from "../../types/v030";
import { exportCollectionToBrunoBundle } from "../../utils/brunoFormat";
import { generateInteractiveHtmlDoc } from "../../utils/htmlDocExport";
import { generateCollectionSdk } from "../../utils/sdkGenerator";
import { SpecDiffView } from "./SpecDiffView";

type ExtendedExportFormat = ExportFormat | "html_doc" | "bruno" | "sdk_ts" | "sdk_py" | "sdk_go";

interface ExportModalProps {
  dict: I18nDict;
  collections: CollectionFile[];
  initialCollectionId: string;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function ExportModal({
  dict,
  collections,
  initialCollectionId,
  onNotify,
  onClose,
}: ExportModalProps) {
  const titleId = useId();
  const [collectionId, setCollectionId] = useState(
    initialCollectionId || collections[0]?.id || ""
  );
  const [modalTab, setModalTab] = useState<"export" | "diff">("export");
  const [format, setFormat] = useState<ExtendedExportFormat>("markdown");
  const [maskSecrets, setMaskSecrets] = useState(true);
  const [result, setResult] = useState<ExportSpecResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lanPort, setLanPort] = useState(18790);
  const [lanStatus, setLanStatus] = useState<LanShareStatus | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void lanShareStatus().then(setLanStatus).catch(() => undefined);
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleToggleLanShare = async () => {
    if (lanBusy || !selectedCol) return;
    setLanBusy(true);
    try {
      if (lanStatus?.running) {
        setLanStatus(await lanShareStop());
      } else {
        const html = generateInteractiveHtmlDoc(selectedCol, [], maskSecrets);
        const st = await lanShareStart(lanPort || 18790, selectedCol.name, html, JSON.stringify(selectedCol, null, 2));
        setLanStatus(st);
        onNotify(`${(dict as Record<string, string>).lanShareStarted || "LAN Live Docs started"}: ${st.url}`);
      }
    } catch (err: unknown) {
      onNotify(api.extractErrorMessage(err));
    } finally {
      setLanBusy(false);
    }
  };

  const selectedCol = collections.find((c) => c.id === collectionId) ?? collections[0];

  useEffect(() => {
    if (!collectionId || modalTab !== "export") return;
    let active = true;
    setLoading(true);
    setError(null);
    if (format === "html_doc") {
      if (selectedCol) {
        const html = generateInteractiveHtmlDoc(selectedCol, [], maskSecrets);
        const stem = selectedCol.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "api-docs";
        setResult({ format: "markdown", suggestedFilename: `${stem}-docs.html`, mimeType: "text/html", content: html });
      }
      setLoading(false);
      return;
    }
    if (format === "bruno") {
      if (selectedCol) {
        const stem = selectedCol.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "collection";
        setResult({ format: "markdown", suggestedFilename: `${stem}.bru`, mimeType: "text/plain", content: exportCollectionToBrunoBundle(selectedCol, maskSecrets) });
      }
      setLoading(false);
      return;
    }
    if (format === "sdk_ts" || format === "sdk_py" || format === "sdk_go") {
      if (selectedCol) {
        const lang = format === "sdk_ts" ? "typescript" : format === "sdk_py" ? "python" : "go";
        const sdk = generateCollectionSdk(selectedCol, lang, [], maskSecrets);
        setResult({ format: "markdown", suggestedFilename: sdk.filename, mimeType: "text/plain", content: sdk.content });
      }
      setLoading(false);
      return;
    }
    void api
      .exportCollectionSpec(collectionId, format, maskSecrets, selectedCol)
      .then((res) => {
        if (active) setResult(res);
      })
      .catch((err: unknown) => {
        if (active) setError(api.extractErrorMessage(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [collectionId, format, maskSecrets, selectedCol, modalTab]);

  const handleCopy = async () => {
    if (!result) return;
    try {
      await api.copyTextToClipboard(result.content);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1600);
    } catch (err: unknown) {
      onNotify(api.extractErrorMessage(err));
    }
  };

  const handleSave = async () => {
    if (!result) return;
    try {
      const saved = await api.saveTextWithDialog(result.suggestedFilename, result.content);
      if (saved) onNotify(`${dict.exportSaved}: ${saved}`);
    } catch (err: unknown) {
      onNotify(api.extractErrorMessage(err));
    }
  };

  const formats: { id: ExtendedExportFormat; label: string }[] = [
    { id: "markdown", label: dict.exportFormatMarkdown },
    { id: "html_doc", label: dict.exportFormatHtmlDoc },
    { id: "postman_v21", label: dict.exportFormatPostman },
    { id: "open_api30", label: dict.exportFormatOpenApi },
    { id: "http_file", label: dict.exportFormatHttpFile },
    { id: "bruno", label: "Bruno .bru" },
    { id: "sdk_ts", label: "TS SDK" },
    { id: "sdk_py", label: "Python SDK" },
    { id: "sdk_go", label: "Go SDK" },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <FileOutput className="w-4 h-4 text-indigo-400" />
              <h3 id={titleId} className="text-sm font-semibold text-slate-100">
                {dict.exportTitle}
              </h3>
            </div>
            <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-md border border-slate-800 text-xs">
              <button type="button" onClick={() => setModalTab("export")} className={`px-2 py-0.5 rounded cursor-pointer ${modalTab === "export" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
                {dict.exportTabExport}
              </button>
              <button type="button" onClick={() => setModalTab("diff")} className={`px-2 py-0.5 rounded inline-flex items-center gap-1 cursor-pointer ${modalTab === "diff" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
                <GitCompare className="w-3 h-3" /><span>{dict.exportTabSpecDiff}</span>
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {modalTab === "diff" && selectedCol ? (
          <div className="flex-1 overflow-y-auto p-4">
            <SpecDiffView dict={dict} collection={selectedCol} onNotify={onNotify} />
          </div>
        ) : (
        <>
        <div className="px-4 py-3 border-b border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <select
              aria-label={dict.runnerSelectCollection}
              value={collectionId}
              onChange={(e) => setCollectionId(e.target.value)}
              className="h-8 px-2.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
            >
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.requests.length})
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1.5 flex-wrap">
              {formats.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFormat(f.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer ${
                    format === f.id
                      ? "bg-indigo-500 text-white border-indigo-500"
                      : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={maskSecrets}
                onChange={(e) => setMaskSecrets(e.target.checked)}
                className="accent-indigo-500"
              />
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>{dict.exportMaskSecrets}</span>
            </label>

            {result && (
              <span className="text-[11px] font-mono text-slate-400">
                {result.suggestedFilename}
              </span>
            )}
          </div>

          <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 flex-wrap text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <Radio className={`w-3.5 h-3.5 ${lanStatus?.running ? "text-emerald-400 animate-pulse" : "text-indigo-400"}`} />
              <span className="font-medium text-slate-200">{(dict as Record<string, string>).lanShareTitle || "LAN Live Docs Share"}</span>
              {lanStatus?.running ? (
                <>
                  <code className="px-2 py-0.5 rounded bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 font-mono text-[11px]">{lanStatus.url}</code>
                  <button type="button" onClick={() => void api.copyTextToClipboard(lanStatus.url).then(() => onNotify(dict.copied))} className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-300 text-[11px] cursor-pointer">{dict.exportCopy}</button>
                  <span className="text-[10px] font-mono text-slate-400">{lanStatus.hits} hits</span>
                </>
              ) : (
                <input type="number" min={1024} max={65535} value={lanPort} onChange={(e) => setLanPort(Number(e.target.value) || 18790)} aria-label="LAN Docs Port" className="w-20 h-7 px-2 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100" />
              )}
            </div>
            <button type="button" disabled={lanBusy || !selectedCol} onClick={() => void handleToggleLanShare()} className={`px-2.5 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 ${lanStatus?.running ? "bg-rose-600 hover:bg-rose-500 text-white" : "bg-emerald-600 hover:bg-emerald-500 text-white"}`}>
              {lanStatus?.running ? <Square className="w-3 h-3" /> : <Radio className="w-3 h-3" />}
              <span>{lanStatus?.running ? ((dict as Record<string, string>).lanShareStop || "Stop LAN Docs") : ((dict as Record<string, string>).lanShareStart || "Start LAN Docs")}</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-slate-950 p-4">
          {loading ? (
            <div className="text-xs text-slate-400">{dict.generating}</div>
          ) : error ? (
            <div className="text-xs font-mono text-rose-400">{error}</div>
          ) : (
            <pre className="text-xs font-mono text-slate-200 leading-relaxed whitespace-pre-wrap break-all">
              {result?.content ?? ""}
            </pre>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer"
          >
            {dict.close}
          </button>
          <button
            type="button"
            disabled={!result}
            onClick={() => void handleCopy()}
            className="px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? dict.copied : dict.exportCopy}</span>
          </button>
          <button
            type="button"
            disabled={!result}
            onClick={() => void handleSave()}
            className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{dict.exportSaveFile}</span>
          </button>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
