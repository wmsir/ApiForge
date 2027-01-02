import { Activity, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { I18nDict } from "../i18n";
import { extractErrorMessage } from "../services/tauriBridge";
import { trayGetStatus, traySetSystemProxyState } from "../services/v080Bridge";
import type { TrayStatus } from "../types/v080";

const DEFAULT_PROXY_PORT = 8899;
const SYNC_INTERVAL_MS = 6000;
const PROXY_STATUS_EVENT = "apiforge:system-proxy-changed";

export interface StatusBarProxyPillProps {
  dict: I18nDict;
  capturedCount?: number;
  onOpenProxy?: () => void;
  onNotify?: (msg: string) => void;
}

function resolveProxyPort(status: TrayStatus | null): number {
  const port = status?.proxyPort;
  return typeof port === "number" && Number.isFinite(port) && port > 0
    ? Math.trunc(port)
    : DEFAULT_PROXY_PORT;
}

function formatCapturedBadge(count: number): string {
  if (count > 999) return "999+";
  return String(Math.trunc(count));
}

export function StatusBarProxyPill({
  dict,
  capturedCount,
  onOpenProxy,
  onNotify,
}: StatusBarProxyPillProps) {
  const [trayStatus, setTrayStatus] = useState<TrayStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);

  const syncTrayStatus = useCallback(async () => {
    if (busyRef.current) return;
    try {
      const next = await trayGetStatus();
      if (aliveRef.current) {
        setTrayStatus(next);
      }
    } catch {
      // Keep previous status when background status poll fails transiently.
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void syncTrayStatus();

    const handleFocus = () => {
      void syncTrayStatus();
    };
    const handleVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void syncTrayStatus();
      }
    };
    const handleExternalSync = () => {
      void syncTrayStatus();
    };

    if (typeof window !== "undefined") {
      window.addEventListener("focus", handleFocus);
      window.addEventListener(PROXY_STATUS_EVENT, handleExternalSync);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibility);
    }

    const timer =
      typeof window !== "undefined"
        ? window.setInterval(() => {
            if (typeof document === "undefined" || document.visibilityState === "visible") {
              void syncTrayStatus();
            }
          }, SYNC_INTERVAL_MS)
        : null;

    return () => {
      aliveRef.current = false;
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", handleFocus);
        window.removeEventListener(PROXY_STATUS_EVENT, handleExternalSync);
        if (timer !== null) {
          window.clearInterval(timer);
        }
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibility);
      }
    };
  }, [syncTrayStatus]);

  const enabled = trayStatus?.systemProxyEnabled ?? false;
  const port = resolveProxyPort(trayStatus);
  const showCount = typeof capturedCount === "number" && capturedCount > 0;
  const systemProxyLabel = dict.proxySystemProxy || "System Proxy";
  const captureProxyLabel = dict.modeProxy || "Capture Proxy";

  const handleToggle = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const next = await traySetSystemProxyState(!enabled, port);
      if (aliveRef.current) {
        setTrayStatus(next);
      }
      onNotify?.(
        next.systemProxyEnabled
          ? dict.proxySysProxyOn || "System proxy enabled"
          : dict.proxySysProxyOff || "System proxy disabled"
      );
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(PROXY_STATUS_EVENT, { detail: next }));
      }
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) {
        setBusy(false);
      }
    }
  };

  const handleContextMenu = (e: MouseEvent<HTMLButtonElement>) => {
    if (!onOpenProxy) return;
    e.preventDefault();
    onOpenProxy();
  };

  const tooltip = onOpenProxy
    ? `${systemProxyLabel} (:${port}) · ${enabled ? "ON" : "OFF"} — ${captureProxyLabel}`
    : `${systemProxyLabel} (:${port}) · ${enabled ? "ON" : "OFF"}`;

  return (
    <div
      className={`inline-flex items-center h-5 rounded-full border text-[10px] leading-none transition-colors ${
        enabled
          ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-200 shadow-[0_0_8px_rgba(16,185,129,0.22)]"
          : "border-slate-700/80 bg-slate-800/70 text-slate-400 hover:border-slate-600"
      }`}
    >
      <button
        type="button"
        onClick={() => void handleToggle()}
        onContextMenu={handleContextMenu}
        aria-pressed={enabled}
        aria-busy={busy}
        aria-disabled={busy}
        title={tooltip}
        className={`inline-flex items-center gap-1.5 h-full px-2 transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1 ${
          onOpenProxy ? "rounded-l-full" : "rounded-full"
        } ${
          busy
            ? "opacity-75 cursor-wait"
            : enabled
              ? "cursor-pointer hover:bg-emerald-500/15 text-emerald-200"
              : "cursor-pointer hover:bg-slate-700/60 hover:text-slate-100"
        }`}
      >
        {busy ? (
          <Loader2
            className="w-2.5 h-2.5 animate-spin motion-reduce:animate-none text-indigo-400 shrink-0"
            aria-hidden="true"
          />
        ) : enabled ? (
          <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
            <span className="animate-ping motion-reduce:hidden absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-65" />
            <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]" />
          </span>
        ) : (
          <span
            className="inline-flex rounded-full h-1.5 w-1.5 bg-slate-500 shrink-0"
            aria-hidden="true"
          />
        )}

        <span className="font-mono font-medium tracking-tight whitespace-nowrap">
          <span>Proxy </span>
          <span className={enabled ? "text-emerald-300/90" : "text-slate-500"}>:{port}</span>
          <span> </span>
          <span className={enabled ? "text-emerald-300 font-semibold" : "text-slate-500"}>
            {enabled ? "ON" : "OFF"}
          </span>
        </span>

        {showCount && (
          <span
            className={`px-1.5 py-0.5 rounded-full font-mono text-[9px] font-semibold leading-none tabular-nums ${
              enabled
                ? "bg-emerald-500/20 text-emerald-200 border border-emerald-400/30"
                : "bg-indigo-500/20 text-indigo-300 border border-indigo-400/30"
            }`}
          >
            {formatCapturedBadge(capturedCount)}
          </span>
        )}
      </button>

      {onOpenProxy && (
        <button
          type="button"
          onClick={onOpenProxy}
          title={captureProxyLabel}
          aria-label={captureProxyLabel}
          className={`inline-flex items-center justify-center h-full px-1.5 rounded-r-full border-l cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:outline-offset-1 ${
            enabled
              ? "border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-100"
              : "border-slate-700/80 text-slate-400 hover:bg-slate-700/70 hover:text-indigo-300"
          }`}
        >
          <Activity className="w-3 h-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
