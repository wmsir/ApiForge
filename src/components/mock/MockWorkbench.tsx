import { Play, Plus, Save, Sparkles, Square, Trash2, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { fmt, formatNumberLocale, type I18nDict, type Locale } from "../../i18n";
import {
  extractErrorMessage,
  mockGenerateFromCollection,
  mockStart,
  mockStop,
  mockUpdateRules,
} from "../../services/tauriBridge";
import { listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import { mockSaveExpectations } from "../../services/v050Bridge";
import type { CollectionFile, MockRule, MockServerStatus } from "../../types/api";
import type { MockExpectationRule } from "../../types/v050";
import { MockExpectationsEditor } from "../modals/MockExpectationsEditor";
import { ProGateBanner } from "../ProGateBanner";
import { MockRuleEditor } from "./MockRuleEditor";

interface MockWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  isPro: boolean;
  collections: CollectionFile[];
  status: MockServerStatus;
  onStatusChange: (status: MockServerStatus) => void;
  onUnlockPro: (notice?: string) => void;
  onNotify: (msg: string) => void;
}

export function MockWorkbench({
  dict,
  locale,
  isPro,
  collections,
  status,
  onStatusChange,
  onUnlockPro,
  onNotify,
}: MockWorkbenchProps) {
  const [port, setPort] = useState(status.port || 9099);
  const [rules, setRules] = useState<MockRule[]>(status.rules);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string>(status.rules[0]?.id ?? "");
  const [genColId, setGenColId] = useState<string>(collections[0]?.id ?? "");
  const [generating, setGenerating] = useState(false);
  const [mockTab, setMockTab] = useState<"routes" | "expectations">("routes");
  const [expectations, setExpectations] = useState<MockExpectationRule[]>([]);

  useEffect(() => {
    void listWorkspaceAssets<MockExpectationRule>("mock_expectations")
      .then((rows) => setExpectations(rows.filter((r) => Boolean(r && r.id))))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!status.running && status.port) setPort(status.port);
  }, [status.port, status.running]);

  useEffect(() => {
    if (!dirty) {
      setRules(status.rules);
      setSelectedId((cur) =>
        status.rules.some((r) => r.id === cur) ? cur : (status.rules[0]?.id ?? "")
      );
    }
  }, [status.rules, dirty]);

  const activeColId = collections.some((c) => c.id === genColId)
    ? genColId
    : (collections[0]?.id ?? "");

  const effectiveRules = rules.map((r) => {
    const live = status.rules.find((sr) => sr.id === r.id);
    return live ? { ...r, hitCount: live.hitCount } : r;
  });

  const selected = effectiveRules.find((r) => r.id === selectedId) ?? effectiveRules[0] ?? null;

  const handleToggle = async () => {
    if (!status.running && !isPro) {
      onNotify(dict.proActionPrompt);
      onUnlockPro(dict.proActionPrompt);
      return;
    }
    try {
      if (status.running) {
        onStatusChange(await mockStop());
      } else {
        await mockUpdateRules(rules);
        setDirty(false);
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
      setDirty(false);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleGenerate = async () => {
    if (!isPro) {
      onNotify(dict.proActionPrompt);
      onUnlockPro(dict.proActionPrompt);
      return;
    }
    if (!activeColId) return;
    setGenerating(true);
    try {
      const beforeCount = rules.length;
      const nextStatus = await mockGenerateFromCollection(activeColId);
      setRules(nextStatus.rules);
      setDirty(false);
      onStatusChange(nextStatus);
      if (!selectedId && nextStatus.rules[0]) setSelectedId(nextStatus.rules[0].id);
      const added = Math.max(0, nextStatus.rules.length - beforeCount);
      onNotify(fmt(dict.toastMockGenerated, { count: added || nextStatus.rules.length }));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    } finally {
      setGenerating(false);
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
    setDirty(true);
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

      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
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

          <div className="flex items-center gap-1.5 flex-wrap">
            {collections.length > 0 && (
              <div className="flex items-center rounded-md border border-slate-700 bg-slate-950 overflow-hidden">
                <select
                  aria-label={dict.runnerSelectCollection}
                  value={activeColId}
                  onChange={(e) => setGenColId(e.target.value)}
                  className="bg-transparent px-2 py-1 text-xs text-slate-200 outline-none max-w-36 cursor-pointer"
                >
                  {collections.map((c) => (
                    <option key={c.id} value={c.id} className="bg-slate-900">
                      {c.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={generating || !activeColId}
                  onClick={() => void handleGenerate()}
                  className="px-2.5 py-1.5 border-s border-slate-700 text-xs text-indigo-300 hover:bg-indigo-950 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>{generating ? dict.generating : dict.mockGenerateFromCol}</span>
                </button>
              </div>
            )}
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

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 text-[11px] text-indigo-300/90 bg-indigo-950/30 border border-indigo-500/20 rounded-md px-2.5 py-1 flex-1 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span className="truncate">{dict.mockDynamicHint}</span>
          </div>
          <div className="flex items-center bg-slate-950 p-0.5 rounded-md border border-slate-800 text-[11px]">
            <button type="button" onClick={() => setMockTab("routes")} className={`px-2.5 py-0.5 rounded cursor-pointer ${mockTab === "routes" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              {(dict as Record<string, string>).mockTabRoutes || "Static Routes"} ({effectiveRules.length})
            </button>
            <button type="button" onClick={() => setMockTab("expectations")} className={`px-2.5 py-0.5 rounded cursor-pointer ${mockTab === "expectations" ? "bg-indigo-500 text-white font-semibold" : "text-slate-400 hover:text-slate-100"}`}>
              {(dict as Record<string, string>).mockTabExpectations || "Smart Expectations"} ({expectations.length})
            </button>
          </div>
        </div>
      </div>

      {mockTab === "expectations" ? (
        <div className="flex-1 overflow-y-auto p-3">
          <MockExpectationsEditor
            dict={dict}
            expectations={expectations}
            onChange={setExpectations}
            onSyncServer={async (next) => {
              const count = await mockSaveExpectations(next);
              for (const rule of next) void saveWorkspaceAsset("mock_expectations", rule.id, rule).catch(() => undefined);
              onNotify(`${(dict as Record<string, string>).mockExpSynced || "Synced smart expectations"}: ${count}`);
            }}
          />
        </div>
      ) : (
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

        <MockRuleEditor dict={dict} selected={selected} onUpdate={updateSelected} />
      </div>
      )}
    </div>
  );
}
