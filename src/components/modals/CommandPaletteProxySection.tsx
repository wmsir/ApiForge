import { Activity, Layers, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import type { I18nDict } from "../../i18n";
import type { ProxyTrafficEntry } from "../../types/api";
import { formatBytes, formatMs, methodBadgeClass } from "../../utils/format";

const MAX_PROXY_ENTRY_MATCHES = 8;

export interface ProPaletteItem {
  id: string;
  kind: string;
  title: string;
  subtitle: string;
  badge?: string;
  run: () => void;
}

export interface BuildProPaletteParams {
  dict: I18nDict;
  query: string;
  proxyEntries?: ProxyTrafficEntry[];
  onSelectProxyEntry?: (entry: ProxyTrafficEntry) => void;
  onToggleSystemProxy?: () => void;
  onOpenTrash?: () => void;
  onOpenEnvMatrix?: () => void;
  onOpenAiAssistant?: () => void;
}

interface ScoredCandidate {
  item: ProPaletteItem;
  score: number;
  priority: number;
  timestampMs: number;
}

function getOptionalDictString(dict: I18nDict, key: string, fallback: string): string {
  const rec = dict as Record<string, unknown>;
  const val = rec[key];
  return typeof val === "string" && val.trim().length > 0 ? val : fallback;
}

function extractHost(entry: ProxyTrafficEntry): string {
  if (entry.host && entry.host.trim().length > 0) {
    return entry.host.trim();
  }
  try {
    return new URL(entry.url).host;
  } catch {
    return "";
  }
}

function isBoundaryChar(ch: string | undefined): boolean {
  return !ch || ch === "/" || ch === "." || ch === "-" || ch === "_" || ch === " " || ch === ":" || ch === "?";
}

function scoreSubsequence(token: string, field: string): number {
  if (token.length < 2 || /^\d+$/.test(token)) return 0;
  let ti = 0;
  let prevMatchIdx = -2;
  let streak = 0;
  let boundaryHits = 0;
  let firstIdx = -1;
  let lastIdx = -1;

  for (let fi = 0; fi < field.length && ti < token.length; fi += 1) {
    if (field[fi] === token[ti]) {
      if (firstIdx === -1) firstIdx = fi;
      lastIdx = fi;
      if (fi === prevMatchIdx + 1) {
        streak += 1;
      }
      if (isBoundaryChar(field[fi - 1])) {
        boundaryHits += 1;
      }
      prevMatchIdx = fi;
      ti += 1;
    }
  }

  if (ti < token.length || firstIdx < 0 || lastIdx < firstIdx) return 0;
  const span = lastIdx - firstIdx + 1;
  // Require reasonable compactness or boundary hits so long URLs do not match random letters.
  if (span > token.length * 4 && boundaryHits < Math.min(2, token.length)) {
    return 0;
  }
  return 16 + Math.min(12, streak * 3) + Math.min(10, boundaryHits * 3);
}

function scoreTokenAgainstField(token: string, rawField: string): number {
  const field = rawField.trim().toLowerCase();
  if (!field) return 0;
  if (field === token) return 100;
  if (field.startsWith(token)) return 80;

  const idx = field.indexOf(token);
  if (idx >= 0) {
    return isBoundaryChar(field[idx - 1]) ? 65 : 50;
  }

  return scoreSubsequence(token, field);
}

function scoreQueryMatch(query: string, fields: string[]): number {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return 1;

  const tokens = normalized.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 1;

  let total = 0;
  for (const token of tokens) {
    let best = 0;
    for (const field of fields) {
      const score = scoreTokenAgainstField(token, field);
      if (score > best) best = score;
    }
    if (best === 0) return 0;
    total += best;
  }
  return total;
}

export function buildProPaletteItems(params: BuildProPaletteParams): ProPaletteItem[] {
  const {
    dict,
    query,
    proxyEntries,
    onSelectProxyEntry,
    onToggleSystemProxy,
    onOpenTrash,
    onOpenEnvMatrix,
    onOpenAiAssistant,
  } = params;

  const actionKind = dict.commandKindAction || "Action";
  const proxyKind = dict.modeProxy || "Capture Proxy";
  const quickCandidates: ScoredCandidate[] = [];

  const pushQuickCommand = (
    id: string,
    title: string,
    subtitle: string,
    badge: string,
    keywords: string[],
    run: () => void
  ) => {
    const score = scoreQueryMatch(query, [title, subtitle, actionKind, badge, ...keywords]);
    if (score > 0) {
      quickCandidates.push({
        item: { id, kind: actionKind, title, subtitle, badge, run },
        score,
        priority: 2,
        timestampMs: 0,
      });
    }
  };

  if (onToggleSystemProxy) {
    const sysProxyText = dict.proxySystemProxy || "System Proxy";
    pushQuickCommand(
      "pro-toggle-system-proxy",
      getOptionalDictString(dict, "commandToggleSystemProxy", "Toggle System Proxy"),
      `${sysProxyText} · ${proxyKind}`,
      "PROXY",
      ["toggle", "system", "proxy", "capture", "mitm", "tray", sysProxyText, proxyKind],
      onToggleSystemProxy
    );
  }

  if (onOpenTrash) {
    const trashSubtitle = dict.trashBatchTitle || "Recycle Bin & Batch Operations";
    pushQuickCommand(
      "pro-open-trash",
      getOptionalDictString(dict, "commandOpenTrash", "Open Recycle Bin & Batch Ops"),
      trashSubtitle,
      "PRO",
      ["recycle", "bin", "trash", "batch", "ops", "restore", trashSubtitle, dict.trashBatchBtn || ""],
      onOpenTrash
    );
  }

  if (onOpenEnvMatrix) {
    const envTitle = dict.envTitle || "Multi-Environment Variables";
    pushQuickCommand(
      "pro-open-env-matrix",
      getOptionalDictString(dict, "commandOpenEnvMatrix", "Open Multi-Env Matrix"),
      `${envTitle} · Matrix`,
      "ENV",
      ["multi", "env", "environment", "matrix", "diff", "variables", "globals", envTitle],
      onOpenEnvMatrix
    );
  }

  if (onOpenAiAssistant) {
    const aiTitle = dict.aiModalTitle || "AI API Assistant";
    pushQuickCommand(
      "pro-open-ai-assistant",
      getOptionalDictString(dict, "commandOpenAiAssistant", "Open AI Assistant"),
      aiTitle,
      "AI",
      ["ai", "assistant", "generate", "prompt", aiTitle, dict.aiAssistBtn || ""],
      onOpenAiAssistant
    );
  }

  const entryCandidates: ScoredCandidate[] = [];
  if (proxyEntries && proxyEntries.length > 0) {
    for (const entry of proxyEntries) {
      const host = extractHost(entry);
      const method = (entry.method || "GET").toUpperCase();
      const statusText = String(entry.status);
      const score = scoreQueryMatch(query, [
        entry.url,
        method,
        host,
        statusText,
        `http ${statusText}`,
      ]);
      if (score <= 0) continue;

      const subtitleParts = [`HTTP ${statusText}`, formatMs(entry.durationMs)];
      if (host) subtitleParts.push(host);
      if (entry.sizeBytes > 0) subtitleParts.push(formatBytes(entry.sizeBytes));

      entryCandidates.push({
        item: {
          id: `proxy-entry-${entry.id}`,
          kind: proxyKind,
          title: entry.url,
          subtitle: subtitleParts.join(" · "),
          badge: method,
          run: () => {
            onSelectProxyEntry?.(entry);
          },
        },
        score,
        priority: 1,
        timestampMs: entry.timestampMs,
      });
    }
  }

  entryCandidates.sort((a, b) => b.score - a.score || b.timestampMs - a.timestampMs);
  const topProxyEntries = entryCandidates.slice(0, MAX_PROXY_ENTRY_MATCHES);

  const combined = [...quickCandidates, ...topProxyEntries];
  if (query.trim().length > 0) {
    combined.sort(
      (a, b) => b.score - a.score || b.priority - a.priority || b.timestampMs - a.timestampMs
    );
  }

  return combined.map((candidate) => candidate.item);
}

export function getProPaletteItemIcon(itemId: string): ReactNode {
  switch (itemId) {
    case "pro-toggle-system-proxy":
      return <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />;
    case "pro-open-trash":
      return <Trash2 className="w-3.5 h-3.5 text-rose-400" aria-hidden="true" />;
    case "pro-open-env-matrix":
      return <Layers className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />;
    case "pro-open-ai-assistant":
      return <Sparkles className="w-3.5 h-3.5 text-violet-400" aria-hidden="true" />;
    default:
      return <Activity className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />;
  }
}

export interface CommandPaletteProxySectionProps {
  items: ProPaletteItem[];
  selectedId?: string | null;
  heading?: string;
  onHoverItem?: (id: string) => void;
  onExecuteItem: (item: ProPaletteItem) => void;
}

export function CommandPaletteProxySection({
  items,
  selectedId,
  heading,
  onHoverItem,
  onExecuteItem,
}: CommandPaletteProxySectionProps) {
  if (items.length === 0) return null;

  return (
    <div className="divide-y divide-slate-800/60">
      {heading && (
        <div className="px-3.5 py-1.5 bg-slate-950/70 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          {heading}
        </div>
      )}
      {items.map((item) => {
        const isSelected = selectedId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onMouseEnter={() => onHoverItem?.(item.id)}
            onClick={() => onExecuteItem(item)}
            className={`w-full px-3.5 py-2 flex items-center gap-2.5 text-start cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-indigo-400 focus-visible:-outline-offset-2 ${
              isSelected
                ? "bg-indigo-950/70 text-slate-100"
                : "hover:bg-slate-800/60 text-slate-200"
            }`}
          >
            <span className="shrink-0">{getProPaletteItemIcon(item.id)}</span>
            {item.badge && (
              <span
                className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded border shrink-0 ${methodBadgeClass(item.badge)}`}
              >
                {item.badge}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium truncate">{item.title}</div>
              <div className="text-[11px] font-mono text-slate-400 truncate">{item.subtitle}</div>
            </div>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-400 shrink-0">
              {item.kind}
            </span>
          </button>
        );
      })}
    </div>
  );
}
