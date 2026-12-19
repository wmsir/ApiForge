import { AlertTriangle, ShieldCheck } from "lucide-react";
import { useMemo } from "react";
import type { I18nDict, Locale } from "../../i18n";
import { formatBytes, MAX_DISPLAY_CHARS, truncateForDisplay } from "../../utils/format";

interface ResponsePreviewViewProps {
  dict: I18nDict;
  locale: Locale;
  body: string;
  contentType: string;
  formattedJson?: string;
  isJson?: boolean;
}

function formatXmlSafe(raw: string): string {
  const normalized = raw.replace(/>\s*</g, ">\n<").trim();
  if (!normalized) return "";
  const lines = normalized.split("\n");
  let depth = 0;
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const isClosing = /^<\/[^>]+>/.test(trimmed);
    const isSelfClosing = /\/>$/.test(trimmed) || /^<[?!]/.test(trimmed);
    const isOpeningWithCloseOnSameLine = /^<[^/!?][^>]*>.*<\/[^>]+>$/.test(trimmed);
    if (isClosing) depth = Math.max(0, depth - 1);
    out.push(`${"  ".repeat(depth)}${trimmed}`);
    if (!isClosing && !isSelfClosing && !isOpeningWithCloseOnSameLine && /^<[^/!?]/.test(trimmed)) {
      depth = Math.min(depth + 1, 20);
    }
  }
  return out.join("\n");
}

export function ResponsePreviewView({
  dict,
  locale,
  body,
  contentType,
  formattedJson,
  isJson = false,
}: ResponsePreviewViewProps) {
  const lowerCt = contentType.toLowerCase();
  const isHtmlOrSvg = lowerCt.includes("html") || lowerCt.includes("svg");
  const isXml = !isHtmlOrSvg && (lowerCt.includes("xml") || body.trimStart().startsWith("<?xml"));

  const capped = useMemo(() => truncateForDisplay(body, MAX_DISPLAY_CHARS), [body]);

  const textPreview = useMemo(() => {
    if (isHtmlOrSvg) return "";
    if (isJson && formattedJson !== undefined) {
      return truncateForDisplay(formattedJson, MAX_DISPLAY_CHARS).text;
    }
    if (isXml) {
      return truncateForDisplay(formatXmlSafe(capped.text), MAX_DISPLAY_CHARS).text;
    }
    return capped.text;
  }, [isHtmlOrSvg, isJson, formattedJson, isXml, capped.text]);

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="px-3 py-1.5 border-b border-slate-800/80 bg-emerald-950/30 text-emerald-300 text-[11px] flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 min-w-0">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
          <span>{dict.previewSandboxHint}</span>
        </div>
        {contentType && (
          <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700/70 shrink-0">
            {contentType.split(";")[0]?.trim() || contentType}
          </span>
        )}
      </div>

      {capped.truncated && (
        <div className="px-3 py-1.5 border-b border-amber-500/30 bg-amber-950/40 text-amber-300 text-[11px] flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            {dict.bodyLargeGuardHint} ({formatBytes(capped.totalChars, locale)})
          </span>
        </div>
      )}

      {isHtmlOrSvg ? (
        <div className="flex-1 min-h-0 p-2 flex flex-col">
          <iframe
            sandbox=""
            referrerPolicy="no-referrer"
            title="Response Preview"
            srcDoc={capped.text}
            className="w-full flex-1 bg-white rounded border border-slate-700"
          />
        </div>
      ) : (
        <pre className="flex-1 overflow-auto p-3 text-xs font-mono leading-relaxed whitespace-pre-wrap break-all text-slate-200">
          {textPreview || dict.emptyValue}
        </pre>
      )}
    </div>
  );
}
