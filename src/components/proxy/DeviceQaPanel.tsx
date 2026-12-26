import { Bug, Loader2, RefreshCw, ShieldCheck, Smartphone, Unlink, Wifi } from "lucide-react";
import { useCallback, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { deviceQaAction } from "../../services/v060Bridge";
import type { DeviceQaDevice, DeviceQaResponse } from "../../types/v060";

export interface DeviceQaPanelProps {
  dict: I18nDict;
  proxyPort: number;
  lanIp?: string;
  onNotify: (msg: string) => void;
}

const INP = "px-2.5 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

export function DeviceQaPanel({ dict, proxyPort, lanIp, onNotify }: DeviceQaPanelProps) {
  const [devices, setDevices] = useState<DeviceQaDevice[]>([]);
  const [serial, setSerial] = useState("");
  const [caPath, setCaPath] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [lastRes, setLastRes] = useState<DeviceQaResponse | null>(null);

  const safeHost = (lanIp || "127.0.0.1").trim();
  const safePort = Number.isFinite(proxyPort) && proxyPort > 0 ? Math.min(65535, Math.floor(proxyPort)) : 8899;

  const runAction = useCallback(async (action: "devices" | "set_proxy" | "clear_proxy" | "push_ca" | "frida_ps") => {
    if (busy) return;
    setBusy(action);
    try {
      const res = await deviceQaAction({
        action,
        serial: serial.trim() || undefined,
        proxyHost: action === "set_proxy" ? safeHost : undefined,
        proxyPort: action === "set_proxy" ? safePort : undefined,
        caCertPath: action === "push_ca" && caPath.trim() ? caPath.trim() : undefined,
      });
      setLastRes(res);
      if (action === "devices" && res.devices.length > 0) {
        setDevices(res.devices);
        if (!serial && res.devices[0]?.serial) setSerial(res.devices[0].serial);
      } else if (action === "devices") {
        setDevices([]);
      }
      onNotify(res.summary || res.error || action);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [busy, serial, safeHost, safePort, caPath, onNotify]);

  return (
    <section className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3 xl:col-span-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 font-semibold text-slate-100">
          <Smartphone className="w-4 h-4 text-indigo-400" />
          <span>{tr(dict, "proxyDeviceQaTitle", "ADB & Frida Local QA Helper")}</span>
          <span className="px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 font-mono text-[10px]">
            {safeHost}:{safePort}
          </span>
        </div>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void runAction("devices")}
          className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 disabled:opacity-40 inline-flex items-center gap-1.5 cursor-pointer"
        >
          {busy === "devices" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5 text-indigo-400" />}
          <span>{tr(dict, "proxyQaRefreshDevices", "Refresh Android Devices")}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
        <label className="md:col-span-4 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "proxyQaDeviceLabel", "Target Device Serial")}</span>
          {devices.length > 0 ? (
            <select value={serial} onChange={(e) => setSerial(e.target.value)} className={`${INP} w-full font-mono`}>
              {devices.map((d) => (
                <option key={d.serial} value={d.serial} className="bg-slate-900">
                  {d.serial} ({d.model || d.product || d.state})
                </option>
              ))}
            </select>
          ) : (
            <input
              value={serial}
              onChange={(e) => setSerial(e.target.value)}
              placeholder={tr(dict, "proxyQaSerialPh", "Auto / emulator-5554")}
              className={`${INP} w-full font-mono`}
            />
          )}
        </label>

        <label className="md:col-span-3 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "proxyQaCaPathLabel", "CA Cert Path (optional)")}</span>
          <input
            value={caPath}
            onChange={(e) => setCaPath(e.target.value)}
            placeholder={tr(dict, "proxyQaCaPathPh", "Default Root CA")}
            className={`${INP} w-full font-mono`}
          />
        </label>

        <div className="md:col-span-5 flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction("set_proxy")}
            className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            {busy === "set_proxy" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wifi className="w-3.5 h-3.5" />}
            <span>{tr(dict, "proxyQaApplyProxy", "Apply Proxy")}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction("clear_proxy")}
            className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {busy === "clear_proxy" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlink className="w-3.5 h-3.5" />}
            <span>{tr(dict, "proxyQaClearProxy", "Clear Proxy")}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction("push_ca")}
            className="px-2.5 py-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-600 hover:text-white disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {busy === "push_ca" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
            <span>{tr(dict, "proxyQaPushCa", "Push Root CA")}</span>
          </button>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void runAction("frida_ps")}
            className="px-2.5 py-1.5 rounded-md border border-amber-500/40 bg-amber-950/60 text-amber-200 hover:bg-amber-600 hover:text-white disabled:opacity-40 font-medium inline-flex items-center gap-1 cursor-pointer"
          >
            {busy === "frida_ps" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bug className="w-3.5 h-3.5" />}
            <span>{tr(dict, "proxyQaFridaPs", "List Frida Processes")}</span>
          </button>
        </div>
      </div>

      {lastRes && (
        <div className="p-2.5 rounded-lg border border-slate-800 bg-slate-950 space-y-1.5 font-mono text-[11px]">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className={lastRes.ok ? "text-emerald-400 font-semibold" : "text-amber-300 font-semibold"}>
              [{lastRes.action}] {lastRes.summary}
            </span>
            {lastRes.devices.length > 0 && <span className="text-indigo-300">{lastRes.devices.length} device(s)</span>}
            {lastRes.processes.length > 0 && <span className="text-sky-300">{lastRes.processes.length} process(es)</span>}
          </div>
          {lastRes.error && <div className="text-rose-400 break-all">{lastRes.error}</div>}
          {(lastRes.output || lastRes.processes.length > 0) && (
            <pre className="p-2 rounded bg-slate-900 border border-slate-800 text-[10px] text-slate-300 max-h-32 overflow-auto whitespace-pre-wrap break-all">
              {lastRes.output || lastRes.processes.join("\n")}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}
