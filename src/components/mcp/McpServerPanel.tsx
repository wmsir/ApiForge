import { Check, Copy, Eye, EyeOff, KeyRound, Play, RefreshCw, ShieldCheck, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatNumberLocale, type I18nDict, type Locale } from "../../i18n";
import {
  mcpServerClearAudit,
  mcpServerRotateToken,
  mcpServerStart,
  mcpServerStop,
  mcpServerUpdateConfig,
} from "../../services/mcpBridge";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { McpAuditEntry, McpServerConfig, McpServerStatus } from "../../types/mcp";
import { maskMcpToken } from "./McpConfigSnippets";
import { McpServerAuditLog } from "./McpServerAuditLog";
import { McpServerQuickConfig } from "./McpServerQuickConfig";

interface McpServerPanelProps {
  dict: I18nDict;
  locale: Locale;
  status: McpServerStatus;
  auditEntries: McpAuditEntry[];
  onStatusChange: (status: McpServerStatus) => void;
  onClearAuditLocal: () => void;
  onNotify: (msg: string) => void;
}

function parseHosts(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function McpServerPanel({
  dict,
  locale,
  status,
  auditEntries,
  onStatusChange,
  onClearAuditLocal,
  onNotify,
}: McpServerPanelProps) {
  const [port, setPort] = useState(status.config.port || 9199);
  const [hostsText, setHostsText] = useState(status.config.allowedHosts.join("\n"));
  const [rateLimit, setRateLimit] = useState(status.config.maxRequestsPerMin || 120);
  const [revealToken, setRevealToken] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const syncedHosts = status.config.allowedHosts.join("\n");

  useEffect(() => {
    setPort(status.config.port || 9199);
  }, [status.config.port, status.running]);

  useEffect(() => {
    setHostsText(syncedHosts);
  }, [syncedHosts]);

  useEffect(() => {
    setRateLimit(status.config.maxRequestsPerMin || 120);
  }, [status.config.maxRequestsPerMin]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const buildConfig = (patch: Partial<McpServerConfig> = {}): McpServerConfig => ({
    ...status.config,
    port: Math.max(1024, Math.min(65535, port || 9199)),
    allowedHosts: parseHosts(hostsText),
    maxRequestsPerMin: Math.max(10, Math.min(600, rateLimit || 120)),
    ...patch,
  });

  const handleToggleServer = async () => {
    setBusy(true);
    try {
      onStatusChange(status.running ? await mcpServerStop() : await mcpServerStart(buildConfig()));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateConfig = async (patch: Partial<McpServerConfig>) => {
    try {
      onStatusChange(await mcpServerUpdateConfig(buildConfig(patch)));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleRotateToken = async () => {
    try {
      onStatusChange(await mcpServerRotateToken());
      onNotify(dict.mcpRotateToken);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleCopyText = async (value: string, markToken = false) => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(value);
      if (markToken) {
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
        setCopiedToken(true);
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedToken(false);
        }, 1500);
      }
      onNotify(dict.copied);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleClearAudit = async () => {
    try {
      onStatusChange(await mcpServerClearAudit());
      onClearAuditLocal();
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const endpointUrl = status.endpointUrl || `http://127.0.0.1:${port}/mcp`;

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-slate-100">{dict.mcpServerTitle}</span>
            <label className="text-xs text-slate-400 flex items-center gap-1.5">
              <span>{dict.mcpPort}</span>
              <input
                type="number"
                min={1024}
                max={65535}
                value={port}
                disabled={status.running}
                onChange={(e) => setPort(Number(e.target.value) || 9199)}
                className="w-20 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 disabled:opacity-60"
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleToggleServer()}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-60 ${
                status.running ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"
              }`}
            >
              {status.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{status.running ? dict.mcpStopServer : dict.mcpStartServer}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyText(endpointUrl)}
              title={dict.mcpEndpointLabel}
              className={`px-2.5 py-1 rounded-full text-[11px] font-mono border inline-flex items-center gap-1.5 cursor-pointer ${
                status.running
                  ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
                  : "bg-slate-800 text-slate-400 border-slate-700"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  status.running ? "bg-emerald-400" : "bg-slate-500"
                }`}
              />
              <span>{status.running ? endpointUrl : dict.mcpStopped}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-[11px] font-mono">
            <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">
              {dict.mcpStatsRequests}: {formatNumberLocale(status.totalRequests, locale)}
            </span>
            <span
              className={`px-2 py-0.5 rounded border ${
                status.rejectedRequests > 0
                  ? "bg-rose-950/60 border-rose-500/40 text-rose-300"
                  : "bg-slate-950 border-slate-800 text-slate-400"
              }`}
            >
              {dict.mcpStatsRejected}: {formatNumberLocale(status.rejectedRequests, locale)}
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-indigo-300">
              {dict.mcpStatsSessions}: {formatNumberLocale(status.activeSessions, locale)}
            </span>
          </div>
        </div>
        <p className="text-[11px] text-slate-400">{dict.mcpServerDesc}</p>
      </div>

      <div className="flex-1 grid grid-cols-1 xl:grid-cols-[1.05fr_1fr] min-h-0 divide-y xl:divide-y-0 xl:divide-x divide-slate-800">
        <div className="overflow-y-auto p-3 space-y-3 bg-slate-950/30">
          <div className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <KeyRound className="w-3.5 h-3.5 text-indigo-400" />
                <span>{dict.mcpAuthTokenLabel}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setRevealToken((v) => !v)}
                  aria-label={dict.revealSecret}
                  className="p-1.5 rounded border border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-100 cursor-pointer"
                >
                  {revealToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  aria-label={dict.mcpAuthTokenLabel}
                  onClick={() => void handleCopyText(status.authToken, true)}
                  className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-200 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
                >
                  {copiedToken ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedToken && <span>{dict.copied}</span>}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRotateToken()}
                  className="px-2 py-1 rounded border border-slate-700 bg-slate-950 text-[11px] text-slate-200 hover:border-amber-500/60 flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3 text-amber-400" />
                  <span>{dict.mcpRotateToken}</span>
                </button>
              </div>
            </div>
            <div className="px-2.5 py-2 rounded-md border border-slate-800 bg-slate-950 font-mono text-xs text-slate-200 break-all select-all">
              {revealToken ? status.authToken : maskMcpToken(status.authToken)}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-900 p-3 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>{dict.mcpPermissionsTitle}</span>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2 p-2 rounded-md border border-emerald-500/30 bg-emerald-950/30">
                <span className="text-slate-200">{dict.mcpScopeRead}</span>
                <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold bg-emerald-950 text-emerald-400 border border-emerald-500/40 shrink-0">
                  ON
                </span>
              </div>

              <label className="flex items-center gap-2 p-2 rounded-md border border-slate-800 bg-slate-950/60 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={status.config.allowWrite}
                  onChange={(e) => void handleUpdateConfig({ allowWrite: e.target.checked })}
                  className="accent-indigo-500"
                />
                <span>{dict.mcpScopeWrite}</span>
              </label>

              <label className="flex items-center gap-2 p-2 rounded-md border border-slate-800 bg-slate-950/60 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={status.config.allowExecute}
                  onChange={(e) => void handleUpdateConfig({ allowExecute: e.target.checked })}
                  className="accent-indigo-500"
                />
                <span>{dict.mcpScopeExecute}</span>
              </label>
            </div>

            {status.config.allowExecute && (
              <div className="pt-1 space-y-2 border-t border-slate-800">
                <label className="block space-y-1">
                  <span className="text-[11px] text-slate-400">{dict.mcpAllowedHosts}</span>
                  <textarea
                    value={hostsText}
                    onChange={(e) => setHostsText(e.target.value)}
                    onBlur={() => void handleUpdateConfig({ allowedHosts: parseHosts(hostsText) })}
                    rows={3}
                    placeholder={"127.0.0.1\n*.local"}
                    className="w-full p-2 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 text-xs text-slate-300">
                  <span>{dict.mcpRateLimitLabel}</span>
                  <input
                    type="number"
                    min={10}
                    max={600}
                    value={rateLimit}
                    onChange={(e) => setRateLimit(Number(e.target.value) || 120)}
                    onBlur={() =>
                      void handleUpdateConfig({
                        maxRequestsPerMin: Math.max(10, Math.min(600, rateLimit || 120)),
                      })
                    }
                    className="w-24 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                  />
                </label>
              </div>
            )}

            <div className="p-2 rounded-md border border-emerald-500/30 bg-emerald-950/25 text-[11px] text-slate-300 flex items-start gap-2">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>{dict.mcpSecurityNote}</span>
            </div>
          </div>

          <McpServerQuickConfig
            dict={dict}
            endpointUrl={endpointUrl}
            authToken={status.authToken}
            config={status.config}
            onNotify={onNotify}
          />
        </div>

        <McpServerAuditLog
          dict={dict}
          locale={locale}
          entries={auditEntries}
          onClear={() => void handleClearAudit()}
        />
      </div>
    </div>
  );
}
