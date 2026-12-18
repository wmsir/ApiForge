import { Play, Plus, Save, Square, Trash2 } from "lucide-react";
import { useState } from "react";
import { formatNumberLocale, type I18nDict, type Locale } from "../../i18n";
import {
  extractErrorMessage,
  mockStart,
  mockStop,
  mockUpdateRules,
} from "../../services/tauriBridge";
import type { MockRule, MockServerStatus } from "../../types/api";
import { ProGateBanner } from "../ProGateBanner";

const MOCK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"];

interface MockWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  isPro: boolean;
  status: MockServerStatus;
  onStatusChange: (status: MockServerStatus) => void;
  onUnlockPro: () => void;
  onNotify: (msg: string) => void;
}

export function MockWorkbench({
  dict,
  locale,
  isPro,
  status,
  onStatusChange,
  onUnlockPro,
  onNotify,
}: MockWorkbenchProps) {
  const [port, setPort] = useState(status.port || 9099);
  const [rules, setRules] = useState<MockRule[]>(status.rules);
  const [selectedId, setSelectedId] = useState<string>(status.rules[0]?.id ?? "");

  const effectiveRules = rules.map((r) => {
    const live = status.rules.find((sr) => sr.id === r.id);
    return live ? { ...r, hitCount: live.hitCount } : r;
  });

  const selected = effectiveRules.find((r) => r.id === selectedId) ?? effectiveRules[0] ?? null;

  const handleToggle = async () => {
    try {
      if (status.running) {
        onStatusChange(await mockStop());
      } else {
        await mockUpdateRules(rules);
        onStatusChange(await mockStart(port));
      }
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleSync = async (nextRules: MockRule[]) => {
    setRules(nextRules);
    try {
      onStatusChange(await mockUpdateRules(nextRules));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const addRule = () => {
    const rule: MockRule = {
      id: `mock-${Date.now()}`,
      name: dict.mockNewRouteName,
      method: "GET",
      path: "/api/demo",
      matchPrefix: false,
      status: 200,
      delayMs: 0,
      headers: [{ key: "Content-Type", value: "application/json", enabled: true }],
      body: '{\n  "ok": true\n}',
      enabled: true,
      hitCount: 0,
    };
    const next = [...rules, rule];
    setSelectedId(rule.id);
    void handleSync(next);
  };

  const updateSelected = (patch: Partial<MockRule>) => {
    if (!selected) return;
    setRules((prev) => prev.map((r) => (r.id === selected.id ? { ...r, ...patch } : r)));
  };

  const removeRule = (id: string) => {
    const next = rules.filter((r) => r.id !== id);
    if (selectedId === id) setSelectedId(next[0]?.id ?? "");
    void handleSync(next);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      {!isPro && <ProGateBanner dict={dict} onUnlock={onUnlockPro} />}

      <div className="p-3 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-200">{dict.mockTitle}</span>
          <label className="text-xs text-slate-400 flex items-center gap-1.5">
            <span>{dict.mockPort}</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={port}
              disabled={status.running}
              onChange={(e) => setPort(Number(e.target.value) || 9099)}
              className="w-20 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
            />
          </label>
          <button
            type="button"
            onClick={handleToggle}
            className={`px-3 py-1.5 rounded-md text-xs font-semibold text-white flex items-center gap-1 cursor-pointer ${
              status.running ? "bg-rose-500 hover:bg-rose-600" : "bg-indigo-500 hover:bg-indigo-600"
            }`}
          >
            {status.running ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{status.running ? dict.stopMock : dict.startMock}</span>
          </button>
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-medium border ${
              status.running
                ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
                : "bg-slate-800 text-slate-400 border-slate-700"
            }`}
          >
            {status.running ? `http://127.0.0.1:${status.port}` : dict.mockStopped}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={addRule}
            className="px-2.5 py-1.5 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-200 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.addMockRule}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSync(rules)}
            className="px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{dict.saveMockRules}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_1.3fr] min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="overflow-y-auto p-3 space-y-1.5 bg-slate-950/30">
          {effectiveRules.map((rule) => (
            <div
              key={rule.id}
              onClick={() => setSelectedId(rule.id)}
              className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer ${
                selected?.id === rule.id
                  ? "bg-indigo-950/80 border-indigo-500/50"
                  : "bg-slate-900 border-slate-800 hover:border-slate-700"
              }`}
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono font-bold text-indigo-400">{rule.method}</span>
                  <span className="font-mono text-slate-100 truncate">{rule.path}</span>
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-emerald-400">
                    {rule.status}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">
                  {rule.name} · {dict.mockHits}:{" "}
                  <span className="font-mono text-indigo-300 font-semibold">
                    {formatNumberLocale(rule.hitCount, locale)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                aria-label={dict.removeRow}
                onClick={(e) => {
                  e.stopPropagation();
                  removeRule(rule.id);
                }}
                className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>

        <div className="overflow-y-auto p-4 bg-slate-900/40">
          {selected ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  value={selected.name}
                  onChange={(e) => updateSelected({ name: e.target.value })}
                  placeholder={dict.mockRuleName}
                  className="px-2.5 py-1.5 text-xs rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selected.enabled}
                      onChange={(e) => updateSelected({ enabled: e.target.checked })}
                      className="accent-indigo-500"
                    />
                    <span>{dict.enabled}</span>
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selected.matchPrefix}
                      onChange={(e) => updateSelected({ matchPrefix: e.target.checked })}
                      className="accent-indigo-500"
                    />
                    <span>{dict.mockPrefix}</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-[100px_1fr_90px_110px] gap-2">
                <select
                  value={selected.method}
                  onChange={(e) => updateSelected({ method: e.target.value })}
                  className="px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-indigo-400"
                >
                  {MOCK_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <input
                  value={selected.path}
                  onChange={(e) => updateSelected({ path: e.target.value })}
                  placeholder="/api/path"
                  className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
                <input
                  type="number"
                  value={selected.status}
                  onChange={(e) => updateSelected({ status: Number(e.target.value) || 200 })}
                  className="px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-emerald-400"
                />
                <input
                  type="number"
                  min={0}
                  max={30000}
                  value={selected.delayMs}
                  onChange={(e) => updateSelected({ delayMs: Number(e.target.value) || 0 })}
                  title={dict.mockDelayMs}
                  className="px-2 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-slate-400">{dict.mockResponseBody}</div>
                <textarea
                  value={selected.body}
                  onChange={(e) => updateSelected({ body: e.target.value })}
                  rows={12}
                  className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
              </div>
            </div>
          ) : (
            <div className="text-xs text-slate-500">{dict.mockEmptySelect}</div>
          )}
        </div>
      </div>
    </div>
  );
}
