import { BookmarkPlus, Clock, Play, RefreshCw, Sparkles, Square, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";

export const GRPC_META_PRESETS_STORAGE_KEY = "apiforge.grpcMetaPresets.v1";

export interface GrpcMetaPresetItem {
  id: string;
  name: string;
  metadataText: string;
  updatedAt: number;
}

export interface GrpcProControlsProps {
  dict: I18nDict;
  metadataText: string;
  onApplyMetadata: (next: string) => void;
  onRefreshReflection?: () => void;
  onSendTick?: () => void;
  connected?: boolean;
  onNotify?: (msg: string) => void;
}

const DEFAULT_PRESETS: GrpcMetaPresetItem[] = [
  {
    id: "preset-bearer",
    name: "Bearer Auth",
    metadataText: "authorization: Bearer {{access_token}}\nx-request-id: req-001",
    updatedAt: 1,
  },
  {
    id: "preset-tenant",
    name: "Tenant & Trace",
    metadataText: "x-tenant-id: default\ntraceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    updatedAt: 2,
  },
  {
    id: "preset-deadline",
    name: "Deadline & Locale",
    metadataText: "grpc-timeout: 15S\naccept-language: en-US",
    updatedAt: 3,
  },
];

const INP = "px-2 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";
const tr = (dict: I18nDict, key: string, fb: string): string => (dict as Record<string, string>)[key] || fb;

function loadPresets(): GrpcMetaPresetItem[] {
  try {
    const raw = globalThis.localStorage?.getItem(GRPC_META_PRESETS_STORAGE_KEY);
    if (!raw) return DEFAULT_PRESETS;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PRESETS;
    const valid = parsed.filter((item): item is GrpcMetaPresetItem => {
      if (!item || typeof item !== "object") return false;
      const rec = item as Record<string, unknown>;
      return typeof rec.id === "string" && typeof rec.name === "string" && typeof rec.metadataText === "string";
    });
    return valid.length > 0 ? valid : DEFAULT_PRESETS;
  } catch {
    return DEFAULT_PRESETS;
  }
}

function savePresets(items: GrpcMetaPresetItem[]): void {
  try {
    globalThis.localStorage?.setItem(GRPC_META_PRESETS_STORAGE_KEY, JSON.stringify(items));
  } catch {
    /* ignore storage quota errors */
  }
}

function formatClock(ts: number | null): string {
  if (!ts) return "--:--:--";
  try {
    return new Date(ts).toLocaleTimeString([], { hour12: false });
  } catch {
    return "--:--:--";
  }
}

export function GrpcProControls({
  dict,
  metadataText,
  onApplyMetadata,
  onRefreshReflection,
  onSendTick,
  connected = false,
  onNotify,
}: GrpcProControlsProps) {
  const uid = useId();
  const [presets, setPresets] = useState<GrpcMetaPresetItem[]>(() => loadPresets());
  const [selectedId, setSelectedId] = useState<string>("");
  const [presetName, setPresetName] = useState<string>("");
  const [lastReflectedAt, setLastReflectedAt] = useState<number | null>(null);
  const [intervalMs, setIntervalMs] = useState<number>(1000);
  const [autoRunning, setAutoRunning] = useState<boolean>(false);
  const [tickCount, setTickCount] = useState<number>(0);

  const onSendTickRef = useRef(onSendTick);
  onSendTickRef.current = onSendTick;

  useEffect(() => {
    if (!connected && autoRunning) {
      setAutoRunning(false);
    }
  }, [connected, autoRunning]);

  useEffect(() => {
    if (!autoRunning || !connected) return;
    const safeMs = Math.max(100, Math.min(60000, Math.floor(intervalMs) || 1000));
    const timer = globalThis.setInterval(() => {
      onSendTickRef.current?.();
      setTickCount((c) => c + 1);
    }, safeMs);
    return () => globalThis.clearInterval(timer);
  }, [autoRunning, connected, intervalMs]);

  const handleRefreshReflection = () => {
    setLastReflectedAt(Date.now());
    onRefreshReflection?.();
    onNotify?.(tr(dict, "grpcReflectionRefreshed", "Reflection cache refreshed"));
  };

  const handleApplyPreset = (id: string) => {
    setSelectedId(id);
    const found = presets.find((p) => p.id === id);
    if (!found) return;
    onApplyMetadata(found.metadataText);
    onNotify?.(`${tr(dict, "grpcPresetApplied", "Applied metadata preset")}: ${found.name}`);
  };

  const handleSavePreset = () => {
    const cleanName = presetName.trim();
    if (!cleanName) {
      onNotify?.(tr(dict, "grpcPresetNameRequired", "Enter a preset name first"));
      return;
    }
    const now = Date.now();
    const existing = presets.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());
    const nextItem: GrpcMetaPresetItem = {
      id: existing ? existing.id : `grpc-meta-${now.toString(36)}`,
      name: cleanName,
      metadataText,
      updatedAt: now,
    };
    const nextList = [nextItem, ...presets.filter((p) => p.id !== nextItem.id)];
    setPresets(nextList);
    savePresets(nextList);
    setSelectedId(nextItem.id);
    setPresetName("");
    onNotify?.(`${tr(dict, "grpcMetaPresetSaved", "Saved metadata preset")}: ${cleanName}`);
  };

  const handleDeletePreset = () => {
    if (!selectedId) return;
    const target = presets.find((p) => p.id === selectedId);
    const nextList = presets.filter((p) => p.id !== selectedId);
    setPresets(nextList);
    savePresets(nextList);
    setSelectedId("");
    if (target) {
      onNotify?.(`${tr(dict, "grpcMetaPresetDeleted", "Deleted preset")}: ${target.name}`);
    }
  };

  const handleToggleAutoSend = () => {
    if (autoRunning) {
      setAutoRunning(false);
      onNotify?.(tr(dict, "grpcAutoStreamStopped", "Auto-stream sender stopped"));
      return;
    }
    if (!connected || !onSendTick) {
      onNotify?.(tr(dict, "grpcAutoStreamNeedsConn", "Open a gRPC stream connection first"));
      return;
    }
    setTickCount(0);
    setAutoRunning(true);
    onNotify?.(tr(dict, "grpcAutoStreamStarted", "Auto-stream sender started"));
  };

  const metaLineCount = metadataText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#")).length;

  return (
    <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/50 flex items-center justify-between gap-2 flex-wrap text-xs">
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={handleRefreshReflection}
          className="px-2.5 py-1 rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-200 hover:bg-indigo-600 hover:text-white inline-flex items-center gap-1.5 font-medium cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{tr(dict, "grpcRefreshReflection", "Refresh Reflection")}</span>
        </button>
        <span
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-800 bg-slate-950 font-mono text-[10px] text-slate-400"
          aria-live="polite"
        >
          <Clock className="w-3 h-3 text-slate-500" />
          <span>{formatClock(lastReflectedAt)}</span>
        </span>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        <label htmlFor={`${uid}-preset`} className="text-[11px] text-slate-400 inline-flex items-center gap-1">
          <Sparkles className="w-3 h-3 text-indigo-400" />
          <span>{tr(dict, "grpcMetaPresets", "Metadata Presets")}</span>
        </label>
        <select
          id={`${uid}-preset`}
          value={selectedId}
          onChange={(e) => handleApplyPreset(e.target.value)}
          className={`${INP} max-w-44 font-mono`}
        >
          <option value="" className="bg-slate-900">
            {tr(dict, "grpcSelectPreset", "Select preset")} ({presets.length})
          </option>
          {presets.map((p) => (
            <option key={p.id} value={p.id} className="bg-slate-900">
              {p.name}
            </option>
          ))}
        </select>
        <input
          value={presetName}
          onChange={(e) => setPresetName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSavePreset();
            }
          }}
          aria-label={tr(dict, "grpcNewPresetName", "New preset name")}
          placeholder={tr(dict, "grpcPresetNamePh", "Preset name...")}
          className={`${INP} w-32`}
        />
        <button
          type="button"
          onClick={handleSavePreset}
          className="px-2 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
        >
          <BookmarkPlus className="w-3.5 h-3.5 text-emerald-400" />
          <span>{tr(dict, "save", "Save")} ({metaLineCount})</span>
        </button>
        {selectedId && (
          <button
            type="button"
            onClick={handleDeletePreset}
            aria-label={tr(dict, "grpcDeletePreset", "Delete selected preset")}
            className="p-1.5 rounded-md border border-slate-700 bg-slate-950 text-slate-400 hover:text-rose-400 hover:border-rose-500/40 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        <label htmlFor={`${uid}-interval`} className="text-[11px] text-slate-400">
          {tr(dict, "grpcAutoStreamInterval", "Auto-Send (ms)")}
        </label>
        <input
          id={`${uid}-interval`}
          type="number"
          min={100}
          max={60000}
          step={100}
          disabled={autoRunning}
          value={intervalMs}
          onChange={(e) => setIntervalMs(Math.max(100, Math.min(60000, Number(e.target.value) || 1000)))}
          className={`${INP} w-20 font-mono disabled:opacity-50`}
        />
        <button
          type="button"
          aria-pressed={autoRunning}
          disabled={!autoRunning && (!connected || !onSendTick)}
          onClick={handleToggleAutoSend}
          className={`px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
            autoRunning
              ? "bg-rose-600 hover:bg-rose-500 text-white"
              : "bg-emerald-600 hover:bg-emerald-500 text-white"
          }`}
        >
          {autoRunning ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          <span>{autoRunning ? tr(dict, "stop", "Stop") : tr(dict, "start", "Start")}</span>
        </button>
        <span
          className={`px-2 py-0.5 rounded border font-mono text-[10px] ${
            autoRunning
              ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-300"
              : "border-slate-800 bg-slate-950 text-slate-400"
          }`}
          aria-live="polite"
        >
          {tickCount} {tr(dict, "grpcTicksSent", "sent")}
        </span>
      </div>
    </div>
  );
}
