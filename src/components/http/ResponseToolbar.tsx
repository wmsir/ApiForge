import {
  Bookmark, BookmarkPlus, Check, Code2, Copy, Download, Eye, GitCompare, ListTree, Pin, Server,
  ShieldCheck, Sparkles, Terminal, Wand2,
} from "lucide-react";
import type { I18nDict, Locale } from "../../i18n";
import type { HttpResponseData } from "../../types/api";
import { formatMs, statusBadgeClass } from "../../utils/format";
import type { PinnedBaseline } from "./ResponseDiffView";
import { ResponseSizeBreakdownPopover } from "./ResponseSizeBreakdownPopover";

export type RespTab =
  | "pretty" | "tree" | "preview" | "visualizer" | "headers" | "cookies" | "assertions"
  | "schema" | "plugins" | "console" | "examples" | "diff" | "raw";

interface ResponseToolbarProps {
  dict: I18nDict;
  locale: Locale;
  tab: RespTab;
  onSelectTab: (tab: RespTab) => void;
  response: HttpResponseData;
  isJson: boolean;
  examplesCount: number;
  baseline: PinnedBaseline | null;
  copiedBody: boolean;
  onCopyBody: () => void;
  onSaveBody: () => void;
  onPinBaseline: () => void;
  onSaveExample?: () => void;
  onAutoGenerateAssertions?: () => void;
  onOpenTypeGen?: () => void;
  onSaveAsMock?: () => void;
  onInspectTls?: (url: string) => void;
}

export function ResponseToolbar({
  dict, locale, tab, onSelectTab, response, isJson, examplesCount, baseline, copiedBody,
  onCopyBody, onSaveBody, onPinBaseline, onSaveExample, onAutoGenerateAssertions,
  onOpenTypeGen, onSaveAsMock, onInspectTls,
}: ResponseToolbarProps) {
  const scriptTests = response.scriptTests ?? [];
  const passedCount =
    response.assertions.filter((a) => a.passed).length +
    scriptTests.filter((t) => t.passed).length;
  const totalChecks = response.assertions.length + scriptTests.length;
  const cookies = response.cookies ?? [];

  const respTabs: { id: RespTab; label: string }[] = [
    { id: "pretty", label: dict.respPretty },
    ...(isJson ? [{ id: "tree" as const, label: dict.respTree }] : []),
    { id: "preview", label: dict.respPreview },
    { id: "visualizer", label: (dict as Record<string, string>).respVisualizer || "Visualizer" },
    { id: "headers", label: `${dict.respHeaders} (${response.headers.length})` },
    { id: "cookies", label: `${dict.respCookies} (${cookies.length})` },
    { id: "assertions", label: `${dict.respAssertions} (${passedCount}/${totalChecks})` },
    { id: "schema", label: dict.respSchema },
    { id: "plugins", label: `${(dict as Record<string, string>).respPluginInsights || "Insights"}${(response.pluginWidgets?.length ?? 0) > 0 ? ` (${response.pluginWidgets?.length})` : ""}` },
    { id: "console", label: dict.respConsole },
    { id: "examples", label: `${dict.respExamples} (${examplesCount})` },
    { id: "diff", label: dict.respDiff },
    { id: "raw", label: dict.respRaw },
  ];

  return (
    <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between gap-2 flex-wrap">
      <div className="flex items-center gap-1 flex-wrap">
        {respTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelectTab(t.id)}
            className={`px-2 py-1 rounded-md text-xs font-medium cursor-pointer flex items-center gap-1 ${
              tab === t.id
                ? "bg-indigo-950 text-indigo-400 border border-indigo-500/40"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            {t.id === "tree" && <ListTree className="w-3 h-3" />}
            {t.id === "preview" && <Eye className="w-3 h-3" />}
            {t.id === "visualizer" && <Sparkles className="w-3 h-3 text-amber-400" />}
            {t.id === "console" && <Terminal className="w-3 h-3" />}
            {t.id === "examples" && <Bookmark className="w-3 h-3" />}
            {t.id === "diff" && <GitCompare className="w-3 h-3" />}
            <span>{t.label}</span>
          </button>
        ))}
      </div>

      <div className="flex items-center gap-1.5 text-xs font-mono flex-wrap">
        {onAutoGenerateAssertions && (
          <button
            type="button"
            onClick={onAutoGenerateAssertions}
            title={dict.autoGenerateAssertions}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-300 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
          >
            <Wand2 className="w-3 h-3 text-indigo-400" />
            <span>{dict.autoGenerateAssertions}</span>
          </button>
        )}
        {onSaveExample && (
          <button
            type="button"
            onClick={onSaveExample}
            title={dict.saveExample}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-amber-500/60 hover:text-amber-300 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
          >
            <BookmarkPlus className="w-3 h-3 text-amber-400" />
            <span>{dict.saveExample}</span>
          </button>
        )}
        {isJson && onOpenTypeGen && (
          <button
            type="button"
            onClick={onOpenTypeGen}
            title={dict.devToolsTypesTab}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-300 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
          >
            <Code2 className="w-3 h-3 text-indigo-400" />
            <span>{dict.generateTypes}</span>
          </button>
        )}
        {onSaveAsMock && (
          <button
            type="button"
            onClick={onSaveAsMock}
            title={dict.saveAsMock}
            className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-emerald-500/60 hover:text-emerald-300 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
          >
            <Server className="w-3 h-3 text-emerald-400" />
            <span>{dict.saveAsMock}</span>
          </button>
        )}
        <button
          type="button"
          onClick={onCopyBody}
          title={dict.copyBody}
          className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
        >
          {copiedBody ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
          <span>{copiedBody ? dict.copied : dict.copyBody}</span>
        </button>
        <button
          type="button"
          onClick={onSaveBody}
          title={dict.saveBody}
          className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 text-[11px] font-sans flex items-center gap-1 cursor-pointer"
        >
          <Download className="w-3 h-3" />
          <span>{dict.saveBody}</span>
        </button>
        <button
          type="button"
          onClick={onPinBaseline}
          className={`px-2 py-0.5 rounded border text-[11px] font-sans flex items-center gap-1 cursor-pointer ${
            baseline
              ? "border-emerald-500/40 bg-emerald-950/60 text-emerald-400"
              : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"
          }`}
        >
          <Pin className="w-3 h-3" />
          <span>{baseline ? dict.baselinePinned : dict.pinBaseline}</span>
        </button>
        {onInspectTls && /^https:\/\//i.test(response.finalUrl) && (
          <button
            type="button"
            onClick={() => onInspectTls(response.finalUrl)}
            title={(dict as Record<string, string>).tlsInspectTitle || "Inspect TLS Certificate"}
            className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-950/60 text-emerald-300 hover:bg-emerald-600 hover:text-white text-[11px] font-sans inline-flex items-center gap-1 cursor-pointer"
          >
            <ShieldCheck className="w-3 h-3" /><span>TLS</span>
          </button>
        )}
        <span className={`px-2 py-0.5 rounded border font-semibold ${statusBadgeClass(response.status)}`}>
          {response.status} {response.statusText}
        </span>
        <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200">
          {formatMs(response.durationMs, locale)}
        </span>
        <ResponseSizeBreakdownPopover dict={dict} locale={locale} response={response} />
      </div>
    </div>
  );
}
