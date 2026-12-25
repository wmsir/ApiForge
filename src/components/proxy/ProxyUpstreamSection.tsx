import { ArrowRightLeft, Cpu, Save } from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { UpstreamProxyConfig } from "../../types/protocols";

export interface ProxyUpstreamSectionProps {
  dict: I18nDict;
  config: UpstreamProxyConfig;
  onChange: (next: UpstreamProxyConfig) => void;
  onSave: () => void;
}

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

function parseBypassList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function ProxyUpstreamSection({
  dict,
  config,
  onChange,
  onSave,
}: ProxyUpstreamSectionProps) {
  const [bypassDraft, setBypassDraft] = useState(() => config.bypassHosts.join(", "));

  useEffect(() => {
    const normalizedDraft = parseBypassList(bypassDraft).join(",");
    const normalizedProp = config.bypassHosts.join(",");
    if (normalizedDraft !== normalizedProp) {
      setBypassDraft(config.bypassHosts.join(", "));
    }
  }, [config.bypassHosts, bypassDraft]);

  const handleBypassChange = (raw: string) => {
    setBypassDraft(raw);
    onChange({ ...config, bypassHosts: parseBypassList(raw) });
  };

  const activeProtocol = config.protocol === "socks5" ? "socks5" : "http";

  return (
    <div className="space-y-3 text-xs">
      <div className="p-3 rounded-xl border border-indigo-500/30 bg-indigo-950/30 flex items-start gap-2.5">
        <Cpu className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-indigo-300">
              {tr(
                dict,
                "proxySocksProcessTitle",
                "HTTP / HTTPS / SOCKS4 / SOCKS5 & Process Identification"
              )}
            </span>
            <div className="flex items-center gap-1 flex-wrap">
              {["HTTP", "HTTPS", "SOCKS4/4a", "SOCKS5", "PID"].map((tag) => (
                <span
                  key={tag}
                  className="px-1.5 py-0.5 rounded border border-indigo-500/30 bg-slate-950 text-[10px] font-mono text-indigo-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            {tr(
              dict,
              "proxySocksProcessDesc",
              "The capture port auto-detects HTTP, HTTPS, SOCKS4/4a, and SOCKS5 traffic on a single port, and resolves the local client process name for captured entries."
            )}
          </p>
        </div>
      </div>

      <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2 font-semibold text-slate-100">
              <ArrowRightLeft className="w-4 h-4 text-indigo-400" />
              <span>{tr(dict, "proxyUpstreamTitle", "Upstream / Secondary Proxy")}</span>
            </div>
            <p className="text-[11px] text-slate-400">
              {tr(
                dict,
                "proxyUpstreamHint",
                "Chain captured traffic through a corporate or local secondary HTTP / SOCKS5 proxy"
              )}
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => onChange({ ...config, enabled: e.target.checked })}
                className="accent-indigo-500 cursor-pointer"
              />
              <span>{dict.enabled}</span>
            </label>
            <button
              type="button"
              onClick={onSave}
              className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{dict.proxyApplyRules}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          <label className="sm:col-span-3 space-y-1">
            <span className="block text-[11px] text-slate-400">
              {tr(dict, "proxyUpstreamProtocol", "Protocol")}
            </span>
            <select
              value={activeProtocol}
              onChange={(e) => onChange({ ...config, protocol: e.target.value })}
              className="w-full px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            >
              <option value="http" className="bg-slate-900">HTTP</option>
              <option value="socks5" className="bg-slate-900">SOCKS5</option>
            </select>
          </label>
          <label className="sm:col-span-6 space-y-1">
            <span className="block text-[11px] text-slate-400">
              {tr(dict, "proxyUpstreamHost", "Upstream Host")}
            </span>
            <input
              value={config.host}
              onChange={(e) => onChange({ ...config, host: e.target.value })}
              placeholder="127.0.0.1"
              className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </label>
          <label className="sm:col-span-3 space-y-1">
            <span className="block text-[11px] text-slate-400">
              {tr(dict, "proxyUpstreamPort", "Port")}
            </span>
            <input
              type="number"
              min={1}
              max={65535}
              value={config.port}
              onChange={(e) =>
                onChange({
                  ...config,
                  port: Math.min(65535, Math.max(1, Number(e.target.value) || 7890)),
                })
              }
              placeholder="7890"
              className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-400">
              {tr(dict, "proxyUpstreamUser", "Username (optional)")}
            </span>
            <input
              value={config.username}
              onChange={(e) => onChange({ ...config, username: e.target.value })}
              placeholder={dict.authUsername}
              className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-400">
              {tr(dict, "proxyUpstreamPass", "Password (optional)")}
            </span>
            <input
              type="password"
              value={config.password}
              onChange={(e) => onChange({ ...config, password: e.target.value })}
              placeholder={dict.authPassword}
              className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "proxyUpstreamBypass", "Bypass Hosts (comma-separated)")}
          </span>
          <input
            value={bypassDraft}
            onChange={(e) => handleBypassChange(e.target.value)}
            placeholder={tr(
              dict,
              "proxyUpstreamBypassPlaceholder",
              "localhost, 127.0.0.1, *.internal.local"
            )}
            className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        </label>

        {config.enabled && config.host.trim().length > 0 && (
          <div className="px-2.5 py-1.5 rounded border border-emerald-500/30 bg-emerald-950/40 font-mono text-[11px] text-emerald-300">
            {tr(dict, "proxyUpstreamActive", "Forwarding via")}: {activeProtocol}://
            {config.host.trim()}:{config.port}
          </div>
        )}
      </div>
    </div>
  );
}
