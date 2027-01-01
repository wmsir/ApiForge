import {
  Check, Copy, Download, FolderOutput, Loader2, Play, Puzzle, QrCode, RefreshCw, Smartphone, Square, Upload,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import {
  drainLanCompanionTraffic, exportBrowserExtensionBundle, getLanCompanionStatus,
  startLanCompanion, stopLanCompanion, syncLanCompanionWorkspace,
} from "../../services/v080Bridge";
import type { ProxyTrafficEntry } from "../../types/api";
import type { BrowserExtExportResult, LanCompanionStatus } from "../../types/v080";
import { generateQrSvg } from "../../utils/qrCode";

export interface LanCompanionSyncPanelProps {
  dict: I18nDict;
  workspaceSnapshotJson?: string;
  onIngestTraffic?: (entries: ProxyTrafficEntry[]) => void;
  onNotify?: (msg: string) => void;
}

const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function formatSeen(ts: number): string {
  if (!ts) return "--";
  try {
    return new Date(ts).toLocaleTimeString([], { hour12: false });
  } catch {
    return "--";
  }
}

export function LanCompanionSyncPanel({
  dict,
  workspaceSnapshotJson = "{}",
  onIngestTraffic,
  onNotify,
}: LanCompanionSyncPanelProps) {
  const uid = useId();
  const [status, setStatus] = useState<LanCompanionStatus | null>(null);
  const [port, setPort] = useState<number>(4790);
  const [deviceName, setDeviceName] = useState<string>("ApiForge Desktop");
  const [pinInput, setPinInput] = useState<string>("");
  const [extDir, setExtDir] = useState<string>("./apiforge-browser-extension");
  const [extResult, setExtResult] = useState<BrowserExtExportResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    setBusy("refresh");
    try {
      const next = await getLanCompanionStatus();
      setStatus(next);
      if (next.port > 0) setPort(next.port);
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [onNotify]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleCopy = (key: string, text: string) => {
    if (!text) return;
    void copyTextToClipboard(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1400);
      onNotify?.(tr(dict, "copied", "Copied"));
    }).catch((err) => onNotify?.(extractErrorMessage(err)));
  };

  const handleToggleHub = async () => {
    if (busy) return;
    setBusy("toggle");
    try {
      if (status?.running) {
        const next = await stopLanCompanion();
        setStatus(next);
        onNotify?.(tr(dict, "lanCompanionStopped", "LAN Companion Hub stopped"));
      } else {
        const safePort = Number.isFinite(port) && port >= 1024 ? Math.min(65535, Math.floor(port)) : 4790;
        const cleanPin = pinInput.replace(/\D/g, "").slice(0, 6);
        const next = await startLanCompanion({
          port: safePort,
          deviceName: deviceName.trim() || "ApiForge Desktop",
          pin: cleanPin.length === 6 ? cleanPin : null,
        });
        setStatus(next);
        onNotify?.(tr(dict, "lanCompanionStarted", "LAN Companion Hub started"));
      }
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handlePullTraffic = async () => {
    if (busy) return;
    setBusy("pull");
    try {
      const entries = await drainLanCompanionTraffic();
      onIngestTraffic?.(entries);
      onNotify?.(
        entries.length > 0
          ? `${tr(dict, "lanPulledTraffic", "Pulled mobile traffic entries")}: ${entries.length}`
          : tr(dict, "lanNoTrafficQueued", "No queued mobile traffic to pull")
      );
      const next = await getLanCompanionStatus();
      setStatus(next);
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handlePushSnapshot = async () => {
    if (busy) return;
    setBusy("push");
    try {
      const next = await syncLanCompanionWorkspace(workspaceSnapshotJson || "{}");
      setStatus(next);
      onNotify?.(`${tr(dict, "lanSnapshotPushed", "Workspace snapshot synced")} (v${next.workspaceVersion})`);
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleExportExtension = async () => {
    if (busy || !extDir.trim()) return;
    setBusy("export");
    try {
      const res = await exportBrowserExtensionBundle({
        outputDir: extDir.trim(),
        companionPort: status?.port || port || 4790,
        companionPin: status?.pin || pinInput.trim() || "482910",
      });
      setExtResult(res);
      onNotify?.(res.summary || res.error || tr(dict, "browserExtExported", "Extension bundle exported"));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const qrPayload = status?.qrPayload || status?.url || "";
  const qrDataUri = useMemo(() => {
    if (!qrPayload) return "";
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(generateQrSvg(qrPayload, 4, 2))}`;
  }, [qrPayload]);

  const running = Boolean(status?.running);
  const peers = status?.peers ?? [];

  return (
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-4 text-xs xl:col-span-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Smartphone className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "lanCompanionTitle", "Desktop <-> Mobile / HarmonyOS LAN Companion Hub")}</span>
          <span className={`px-2 py-0.5 rounded-full border font-mono text-[10px] ${running ? "border-emerald-500/40 bg-emerald-950/70 text-emerald-300" : "border-slate-700 bg-slate-950 text-slate-400"}`}>
            {running ? tr(dict, "running", "Running") : tr(dict, "stopped", "Stopped")}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button type="button" disabled={busy !== null} onClick={() => void refreshStatus()} className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer">
            <RefreshCw className={`w-3 h-3 text-indigo-400 ${busy === "refresh" ? "animate-spin" : ""}`} />
            <span>{tr(dict, "refresh", "Refresh")}</span>
          </button>
          <button type="button" disabled={busy !== null} onClick={() => void handleToggleHub()} className={`px-3 py-1 rounded-md font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-40 cursor-pointer ${running ? "bg-rose-600 hover:bg-rose-500" : "bg-indigo-500 hover:bg-indigo-600"}`}>
            {busy === "toggle" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{running ? tr(dict, "stop", "Stop") : tr(dict, "start", "Start")}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-7 rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <label className="sm:col-span-5 space-y-1">
              <span className="text-[11px] text-slate-400">{tr(dict, "lanDeviceName", "Desktop Device Name")}</span>
              <input value={deviceName} disabled={running} onChange={(e) => setDeviceName(e.target.value)} className={`${INP} w-full disabled:opacity-50`} />
            </label>
            <label className="sm:col-span-3 space-y-1">
              <span className="text-[11px] text-slate-400">{tr(dict, "port", "Port")}</span>
              <input type="number" min={1024} max={65535} disabled={running} value={port} onChange={(e) => setPort(Number(e.target.value) || 4790)} className={`${INP} w-full font-mono disabled:opacity-50`} />
            </label>
            <label className="sm:col-span-4 space-y-1">
              <span className="text-[11px] text-slate-400">{tr(dict, "lanCustomPin", "Pairing PIN (6 digits)")}</span>
              <input value={pinInput} disabled={running} maxLength={6} onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ""))} placeholder={status?.pin || "Auto"} className={`${INP} w-full font-mono disabled:opacity-50`} />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center p-2.5 rounded-lg border border-slate-800 bg-slate-900/70">
            <div className="sm:col-span-8 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-400">{tr(dict, "lanUrlLabel", "LAN URL")}</span>
                <button type="button" disabled={!status?.url} onClick={() => handleCopy("url", status?.url || "")} className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 disabled:opacity-40 cursor-pointer">
                  {copiedKey === "url" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{tr(dict, "copy", "Copy")}</span>
                </button>
              </div>
              <code className="block px-2 py-1 rounded bg-slate-950 border border-slate-800 font-mono text-emerald-300 truncate">{status?.url || "--"}</code>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-400">{tr(dict, "lanPairingPin", "6-Digit PIN")}:</span>
                  <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/70 font-mono text-sm font-bold tracking-widest text-indigo-200">
                    {status?.pin || "------"}
                  </span>
                  <button type="button" disabled={!status?.pin} onClick={() => handleCopy("pin", status?.pin || "")} aria-label={tr(dict, "copyPin", "Copy Pairing PIN")} className="p-1 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:text-indigo-300 disabled:opacity-40 cursor-pointer">
                    {copiedKey === "pin" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  </button>
                </div>
                <span className="font-mono text-[10px] text-slate-400">
                  v{status?.workspaceVersion ?? 0} · {status?.syncedTrafficCount ?? 0} reqs
                </span>
              </div>
            </div>
            <div className="sm:col-span-4 flex flex-col items-center justify-center gap-1">
              {qrDataUri ? (
                <img src={qrDataUri} alt={tr(dict, "lanQrAlt", "LAN Companion pairing QR code")} className="w-24 h-24 rounded-md border border-slate-700 bg-white p-1" style={{ imageRendering: "pixelated" }} />
              ) : (
                <div className="w-24 h-24 rounded-md border border-dashed border-slate-700 bg-slate-950 flex flex-col items-center justify-center text-slate-500 gap-1">
                  <QrCode className="w-6 h-6" />
                  <span className="text-[10px]">QR</span>
                </div>
              )}
              <span className="text-[10px] text-slate-500">{tr(dict, "lanScanToPair", "Scan with Mobile App")}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button type="button" disabled={busy !== null || !running} onClick={() => void handlePullTraffic()} className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              {busy === "pull" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{tr(dict, "lanPullTrafficBtn", "Pull Mobile Traffic")}</span>
            </button>
            <button type="button" disabled={busy !== null || !running} onClick={() => void handlePushSnapshot()} className="px-3 py-1.5 rounded-md border border-indigo-500/40 bg-indigo-950/70 text-indigo-200 hover:bg-indigo-600 hover:text-white disabled:opacity-40 font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              {busy === "push" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{tr(dict, "lanPushSnapshotBtn", "Push Workspace Snapshot")}</span>
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-300">{tr(dict, "lanPeersHeading", "Connected Peer Devices")} ({peers.length})</div>
            {peers.length === 0 ? (
              <div className="p-2.5 rounded border border-slate-800 bg-slate-900/50 text-slate-500 text-center text-[11px]">
                {tr(dict, "lanNoPeers", "No mobile or HarmonyOS peers connected yet.")}
              </div>
            ) : (
              <div className="max-h-28 overflow-auto rounded border border-slate-800">
                <table className="w-full text-left font-mono text-[10px] border-collapse">
                  <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th scope="col" className="px-2 py-1">Device</th>
                      <th scope="col" className="px-2 py-1">Platform</th>
                      <th scope="col" className="px-2 py-1">Traffic</th>
                      <th scope="col" className="px-2 py-1">Last Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-200">
                    {peers.map((peer) => (
                      <tr key={peer.deviceId}>
                        <td className="px-2 py-1 font-sans font-medium">{peer.name}</td>
                        <td className="px-2 py-1 text-indigo-300">{peer.platform}</td>
                        <td className="px-2 py-1 text-emerald-300">{peer.pushedTrafficCount}</td>
                        <td className="px-2 py-1 text-slate-400">{formatSeen(peer.lastSeenMs)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-slate-200">
            <Puzzle className="w-4 h-4 text-sky-400" />
            <span>{tr(dict, "browserExtTitle", "Browser Companion Extension (Chrome / Edge MV3)")}</span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            {tr(dict, "browserExtDesc", "Export an unpacked Manifest V3 extension pre-configured with your Companion port and PIN to sync active-tab cookies and toggle proxy routing.")}
          </p>
          <div className="space-y-1.5">
            <label htmlFor={`${uid}-extdir`} className="block text-[11px] text-slate-400">{tr(dict, "browserExtOutputDir", "Output Directory")}</label>
            <div className="flex items-center gap-1.5">
              <input id={`${uid}-extdir`} value={extDir} onChange={(e) => setExtDir(e.target.value)} placeholder="./apiforge-browser-extension" className={`${INP} flex-1 font-mono`} />
              <button type="button" disabled={busy !== null || !extDir.trim()} onClick={() => void handleExportExtension()} className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer">
                {busy === "export" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOutput className="w-3.5 h-3.5" />}
                <span>{tr(dict, "browserExtExportBtn", "Export Extension Bundle")}</span>
              </button>
            </div>
          </div>

          {extResult && (
            <div className={`p-2.5 rounded-lg border font-mono text-[10px] space-y-1.5 ${extResult.ok ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-200" : "border-rose-500/40 bg-rose-950/40 text-rose-300"}`}>
              <div>{extResult.summary}</div>
              {extResult.files.length > 0 && (
                <div className="flex items-center gap-1 flex-wrap">
                  {extResult.files.map((f) => (
                    <span key={f} className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300">{f}</span>
                  ))}
                </div>
              )}
              {extResult.error && <div className="text-rose-400">{extResult.error}</div>}
            </div>
          )}

          <div className="pt-2 border-t border-slate-800 space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-300">{tr(dict, "browserExtStepsTitle", "Load-Unpacked Quick Steps")}</div>
            <ol className="space-y-1 text-[11px] text-slate-400 list-decimal list-inside leading-relaxed">
              <li>{tr(dict, "browserExtStep1", "Open chrome://extensions or edge://extensions in your browser.")}</li>
              <li>{tr(dict, "browserExtStep2", "Enable Developer Mode in the top-right corner.")}</li>
              <li>{tr(dict, "browserExtStep3", "Click Load Unpacked and select the exported extension directory.")}</li>
              <li>{tr(dict, "browserExtStep4", "Click the ApiForge icon to pair via LAN PIN and sync cookies.")}</li>
            </ol>
          </div>
        </div>
      </div>
    </section>
  );
}
