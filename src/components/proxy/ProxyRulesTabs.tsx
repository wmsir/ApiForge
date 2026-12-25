import { Plus, Save, Trash2 } from "lucide-react";
import type { I18nDict } from "../../i18n";
import { THROTTLE_PRESETS } from "../../types/proxy";
import type {
  BreakpointPhase,
  BreakpointRule,
  GatewayAction,
  GatewayRule,
  MirrorRule,
  ThrottleConfig,
} from "../../types/api";

interface RulesHeaderProps {
  dict: I18nDict;
  hint: string;
  onAdd?: () => void;
  onSave: () => void;
}

function RulesHeader({ dict, hint, onAdd, onSave }: RulesHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-2 flex-wrap">
      <span className="text-xs text-slate-400">{hint}</span>
      <div className="flex items-center gap-2">
        {onAdd && (
          <button
            type="button"
            onClick={onAdd}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.proxyAddRule}</span>
          </button>
        )}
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
  );
}

export function ProxyMirrorTab({
  dict,
  rules,
  onChange,
  onSave,
}: {
  dict: I18nDict;
  rules: MirrorRule[];
  onChange: (next: MirrorRule[]) => void;
  onSave: () => void;
}) {
  const add = () =>
    onChange([
      {
        id: `mir-${Date.now()}`,
        name: `Mirror #${rules.length + 1}`,
        enabled: true,
        sourceHost: "api.prod.example.com",
        targetHost: "127.0.0.1:8080",
        targetScheme: "http",
      },
      ...rules,
    ]);
  const upd = (id: string, patch: Partial<MirrorRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <RulesHeader dict={dict} hint={dict.proxyMirrorHint} onAdd={add} onSave={onSave} />
      {rules.length === 0 ? (
        <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">{dict.proxyNoRules}</div>
      ) : (
        rules.map((r) => (
          <div key={r.id} className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 flex items-center gap-2 flex-wrap">
            <input type="checkbox" checked={r.enabled} onChange={(e) => upd(r.id, { enabled: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
            <input value={r.name} onChange={(e) => upd(r.id, { name: e.target.value })} placeholder={dict.nameLabel} className="w-36 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <input value={r.sourceHost} onChange={(e) => upd(r.id, { sourceHost: e.target.value })} placeholder="Source host (e.g. api.prod.com)" className="flex-1 min-w-40 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <span className="text-slate-500">→</span>
            <select value={r.targetScheme} onChange={(e) => upd(r.id, { targetScheme: e.target.value })} className="px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-200">
              <option value="" className="bg-slate-900">Keep</option>
              <option value="http" className="bg-slate-900">http</option>
              <option value="https" className="bg-slate-900">https</option>
            </select>
            <input value={r.targetHost} onChange={(e) => upd(r.id, { targetHost: e.target.value })} placeholder="Target host:port" className="flex-1 min-w-40 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-emerald-300" />
            <button type="button" onClick={() => onChange(rules.filter((x) => x.id !== r.id))} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))
      )}
    </div>
  );
}

export function ProxyGatewayTab({
  dict,
  rules,
  onChange,
  onSave,
}: {
  dict: I18nDict;
  rules: GatewayRule[];
  onChange: (next: GatewayRule[]) => void;
  onSave: () => void;
}) {
  const add = () =>
    onChange([
      {
        id: `gw-${Date.now()}`,
        name: `Gateway #${rules.length + 1}`,
        enabled: true,
        urlPattern: "*analytics.example.com*",
        method: "",
        action: "block",
        blockStatus: 403,
        blockBody: "Blocked by ApiForge Gateway",
        suspendMs: 5000,
      },
      ...rules,
    ]);
  const upd = (id: string, patch: Partial<GatewayRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <RulesHeader dict={dict} hint={dict.proxyGatewayHint} onAdd={add} onSave={onSave} />
      {rules.length === 0 ? (
        <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">{dict.proxyNoRules}</div>
      ) : (
        rules.map((r) => (
          <div key={r.id} className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 flex items-center gap-2 flex-wrap">
            <input type="checkbox" checked={r.enabled} onChange={(e) => upd(r.id, { enabled: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
            <input value={r.name} onChange={(e) => upd(r.id, { name: e.target.value })} className="w-32 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <select
              value={r.action}
              onChange={(e) => upd(r.id, { action: e.target.value as GatewayAction })}
              className={`px-2 py-1 rounded border font-semibold ${
                r.action === "block"
                  ? "border-rose-500/40 bg-rose-950/60 text-rose-300"
                  : r.action === "suspend"
                    ? "border-amber-500/40 bg-amber-950/60 text-amber-300"
                    : "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
              }`}
            >
              <option value="block" className="bg-slate-900">{dict.proxyGwBlock}</option>
              <option value="suspend" className="bg-slate-900">{dict.proxyGwSuspend}</option>
              <option value="allow" className="bg-slate-900">{dict.proxyGwAllow}</option>
            </select>
            <input value={r.urlPattern} onChange={(e) => upd(r.id, { urlPattern: e.target.value })} placeholder="URL / host wildcard" className="flex-1 min-w-44 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            {r.action === "block" && (
              <input type="number" value={r.blockStatus} onChange={(e) => upd(r.id, { blockStatus: Number(e.target.value) || 403 })} className="w-20 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            )}
            {r.action === "suspend" && (
              <input type="number" value={r.suspendMs} onChange={(e) => upd(r.id, { suspendMs: Number(e.target.value) || 3000 })} placeholder="ms" className="w-24 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            )}
            <button type="button" onClick={() => onChange(rules.filter((x) => x.id !== r.id))} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))
      )}
    </div>
  );
}

export function ProxyBreakpointTab({
  dict,
  rules,
  pendingCount,
  onChange,
  onSave,
}: {
  dict: I18nDict;
  rules: BreakpointRule[];
  pendingCount: number;
  onChange: (next: BreakpointRule[]) => void;
  onSave: () => void;
}) {
  const add = () =>
    onChange([
      {
        id: `bp-${Date.now()}`,
        name: `Breakpoint #${rules.length + 1}`,
        enabled: true,
        urlPattern: "*api.example.com*",
        method: "",
        phase: "both",
      },
      ...rules,
    ]);
  const upd = (id: string, patch: Partial<BreakpointRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
      <RulesHeader dict={dict} hint={`${dict.proxyBreakpointHint} (${pendingCount})`} onAdd={add} onSave={onSave} />
      {rules.length === 0 ? (
        <div className="p-8 text-center text-slate-500 border border-dashed border-slate-800 rounded-xl">{dict.proxyNoRules}</div>
      ) : (
        rules.map((r) => (
          <div key={r.id} className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 flex items-center gap-2 flex-wrap">
            <input type="checkbox" checked={r.enabled} onChange={(e) => upd(r.id, { enabled: e.target.checked })} className="accent-indigo-500 cursor-pointer" />
            <input value={r.name} onChange={(e) => upd(r.id, { name: e.target.value })} className="w-36 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <select value={r.phase} onChange={(e) => upd(r.id, { phase: e.target.value as BreakpointPhase })} className="px-2 py-1 rounded border border-amber-500/40 bg-amber-950/60 text-amber-300 font-medium">
              <option value="request" className="bg-slate-900">{dict.proxyTabRequest}</option>
              <option value="response" className="bg-slate-900">{dict.proxyTabResponse}</option>
              <option value="both" className="bg-slate-900">{dict.proxyBpBoth}</option>
            </select>
            <select value={r.method} onChange={(e) => upd(r.id, { method: e.target.value })} className="px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-200">
              {["", "GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                <option key={m || "ALL"} value={m} className="bg-slate-900">{m || "ALL"}</option>
              ))}
            </select>
            <input value={r.urlPattern} onChange={(e) => upd(r.id, { urlPattern: e.target.value })} placeholder="URL wildcard or /regex/" className="flex-1 min-w-44 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100" />
            <button type="button" onClick={() => onChange(rules.filter((x) => x.id !== r.id))} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))
      )}
    </div>
  );
}

export function ProxyThrottleTab({
  dict,
  config,
  onChange,
  onSave,
}: {
  dict: I18nDict;
  config: ThrottleConfig;
  onChange: (next: ThrottleConfig) => void;
  onSave: () => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
      <RulesHeader dict={dict} hint={dict.proxyThrottleHint} onSave={onSave} />
      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
        {THROTTLE_PRESETS.map((p) => {
          const active = (!config.enabled && p.id === "off") || (config.enabled && config.profile === p.id);
          return (
            <button
              key={p.id}
              type="button"
              onClick={() =>
                onChange({
                  enabled: p.id !== "off",
                  profile: p.id,
                  latencyMs: p.latencyMs,
                  downloadKbps: p.downloadKbps,
                  uploadKbps: p.uploadKbps,
                  dropRatePct: p.dropRatePct,
                })
              }
              className={`p-3 rounded-xl border text-left cursor-pointer transition-colors ${
                active
                  ? "border-indigo-500 bg-indigo-950/60 text-indigo-200"
                  : "border-slate-800 bg-slate-900/50 text-slate-300 hover:border-slate-700"
              }`}
            >
              <div className="font-semibold">{p.label}</div>
              <div className="text-[11px] font-mono text-slate-400 mt-1">
                RTT {p.latencyMs}ms · ↓{p.downloadKbps} ↑{p.uploadKbps} KB/s · Drop {p.dropRatePct}%
              </div>
            </button>
          );
        })}
      </div>

      <div className="p-3.5 rounded-xl border border-slate-800 bg-slate-900/60 grid grid-cols-2 md:grid-cols-4 gap-3">
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400">{dict.proxyThrottleLatency}</span>
          <input
            type="number"
            min={0}
            max={12000}
            value={config.latencyMs}
            onChange={(e) => onChange({ ...config, enabled: true, profile: "custom", latencyMs: Number(e.target.value) || 0 })}
            className="w-full px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400">{dict.proxyThrottleDown}</span>
          <input
            type="number"
            min={0}
            value={config.downloadKbps}
            onChange={(e) => onChange({ ...config, enabled: true, profile: "custom", downloadKbps: Number(e.target.value) || 0 })}
            className="w-full px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400">{dict.proxyThrottleUp}</span>
          <input
            type="number"
            min={0}
            value={config.uploadKbps}
            onChange={(e) => onChange({ ...config, enabled: true, profile: "custom", uploadKbps: Number(e.target.value) || 0 })}
            className="w-full px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-slate-400">{dict.proxyThrottleDrop}</span>
          <input
            type="number"
            min={0}
            max={100}
            value={config.dropRatePct}
            onChange={(e) => onChange({ ...config, enabled: true, profile: "custom", dropRatePct: Math.min(100, Number(e.target.value) || 0) })}
            className="w-full px-2 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
        </label>
      </div>
    </div>
  );
}
