import { CheckCircle2, Copy, FileCode2, PlusCircle, Variable } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import { suggestVarNameFromPath } from "../../utils/jsonPath";

export interface JsonFieldActionMenuProps {
  dict: I18nDict;
  path: string;
  rawValue: unknown;
  x: number;
  y: number;
  onSetEnvVar?: (key: string, value: string) => void;
  onAddAssertion?: (path: string, expected: string) => void;
  onAddExtractor?: (expression: string, targetVar: string) => void;
  onCopy?: (text: string) => void;
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;
const EST_WIDTH = 264;
const EST_HEIGHT = 248;

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

function normalizeJsonPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "$") return "$";
  if (trimmed.startsWith("$")) return trimmed;
  if (trimmed.startsWith("[")) return `$${trimmed}`;
  return `$.${trimmed}`;
}

function serializeScalarValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function serializePrettyValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatPreview(value: unknown): { text: string; cls: string } {
  if (value === null) return { text: "null", cls: "text-slate-400 italic" };
  if (value === undefined) return { text: "undefined", cls: "text-slate-500 italic" };
  if (typeof value === "string") {
    const clipped = value.length > 28 ? `${value.slice(0, 28)}…` : value;
    return { text: JSON.stringify(clipped), cls: "text-emerald-400" };
  }
  if (typeof value === "number") return { text: String(value), cls: "text-amber-400" };
  if (typeof value === "boolean") return { text: String(value), cls: "text-sky-400" };
  if (Array.isArray(value)) return { text: `Array(${value.length})`, cls: "text-slate-300" };
  if (typeof value === "object") {
    return { text: `Object{${Object.keys(value as Record<string, unknown>).length}}`, cls: "text-slate-300" };
  }
  return { text: String(value), cls: "text-slate-300" };
}

function clampPosition(x: number, y: number, width: number, height: number): { left: number; top: number } {
  if (typeof window === "undefined") return { left: x, top: y };
  const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - height - VIEWPORT_MARGIN);
  return {
    left: Math.max(VIEWPORT_MARGIN, Math.min(x, maxLeft)),
    top: Math.max(VIEWPORT_MARGIN, Math.min(y, maxTop)),
  };
}

export function JsonFieldActionMenu({
  dict,
  path,
  rawValue,
  x,
  y,
  onSetEnvVar,
  onAddAssertion,
  onAddExtractor,
  onCopy,
  onClose,
}: JsonFieldActionMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() =>
    clampPosition(x, y, EST_WIDTH, EST_HEIGHT)
  );

  const normalizedPath = useMemo(() => normalizeJsonPath(path), [path]);
  const suggestedVar = useMemo(() => suggestVarNameFromPath(normalizedPath), [normalizedPath]);
  const scalarText = useMemo(() => serializeScalarValue(rawValue), [rawValue]);
  const copyValueText = useMemo(() => serializePrettyValue(rawValue), [rawValue]);
  const preview = useMemo(() => formatPreview(rawValue), [rawValue]);
  const assertionPreview = useMemo(() => {
    const compact = scalarText.replace(/\s+/g, " ");
    return compact.length > 18 ? `${compact.slice(0, 18)}…` : compact;
  }, [scalarText]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setPos(clampPosition(x, y, rect.width || EST_WIDTH, rect.height || EST_HEIGHT));
  }, [x, y]);

  useEffect(() => {
    const firstItem = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    firstItem?.focus();
  }, []);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const handleWindowChange = () => onClose();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleWindowChange);
    window.addEventListener("blur", handleWindowChange);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleWindowChange);
      window.removeEventListener("blur", handleWindowChange);
    };
  }, [onClose]);

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []
    );
    if (items.length === 0) return;
    const currentIndex = items.findIndex((el) => el === document.activeElement);

    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  };

  const triggerCopy = (text: string) => {
    if (onCopy) onCopy(text);
    else void copyTextToClipboard(text).catch(() => undefined);
    onClose();
  };

  const hasWorkflowActions = Boolean(onSetEnvVar || onAddAssertion || onAddExtractor);

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr(dict, "jsonFieldActions", "JSON Field Actions")}
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={handleMenuKeyDown}
      className="fixed z-50 w-64 max-w-[92vw] rounded-xl border border-slate-700 bg-slate-900/95 backdrop-blur-sm shadow-2xl overflow-hidden text-xs text-slate-100 select-none"
    >
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-950/80 space-y-0.5">
        <div className="font-mono text-[11px] font-semibold text-indigo-300 truncate" title={normalizedPath}>
          {normalizedPath}
        </div>
        <div className={`font-mono text-[10px] truncate ${preview.cls}`} title={scalarText}>
          {preview.text}
        </div>
      </div>

      <div className="py-1">
        {onSetEnvVar && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSetEnvVar(suggestedVar, scalarText);
              onClose();
            }}
            className="w-full px-3 py-1.5 text-start flex items-center justify-between gap-2 text-slate-200 hover:bg-indigo-600/25 hover:text-white focus:bg-indigo-600/25 focus:text-white focus:outline-none cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Variable className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{tr(dict, "jsonSetEnvVar", "Set as Env Variable")}</span>
            </span>
            <span className="font-mono text-[10px] text-slate-400 truncate max-w-[84px] shrink-0">
              {suggestedVar}
            </span>
          </button>
        )}

        {onAddAssertion && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddAssertion(normalizedPath, scalarText);
              onClose();
            }}
            className="w-full px-3 py-1.5 text-start flex items-center justify-between gap-2 text-slate-200 hover:bg-indigo-600/25 hover:text-white focus:bg-indigo-600/25 focus:text-white focus:outline-none cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">{tr(dict, "jsonAddAssertion", "Add Assertion")}</span>
            </span>
            <span className="font-mono text-[10px] text-emerald-300/80 truncate max-w-[90px] shrink-0">
              {`== ${assertionPreview}`}
            </span>
          </button>
        )}

        {onAddExtractor && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onAddExtractor(normalizedPath, suggestedVar);
              onClose();
            }}
            className="w-full px-3 py-1.5 text-start flex items-center justify-between gap-2 text-slate-200 hover:bg-indigo-600/25 hover:text-white focus:bg-indigo-600/25 focus:text-white focus:outline-none cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <PlusCircle className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">{tr(dict, "jsonAddExtractor", "Add Extractor")}</span>
            </span>
            <span className="font-mono text-[10px] text-indigo-300/80 truncate max-w-[84px] shrink-0">
              {normalizedPath}
            </span>
          </button>
        )}

        {hasWorkflowActions && <div className="my-1 border-t border-slate-800" role="separator" />}

        <button
          type="button"
          role="menuitem"
          onClick={() => triggerCopy(normalizedPath)}
          className="w-full px-3 py-1.5 text-start flex items-center justify-between gap-2 text-slate-200 hover:bg-slate-800 focus:bg-slate-800 focus:outline-none cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <FileCode2 className="w-3.5 h-3.5 text-sky-400 shrink-0" />
            <span className="truncate">{tr(dict, "copyJsonPath", "Copy JSONPath")}</span>
          </span>
          <span className="font-mono text-[10px] text-slate-500 shrink-0">$</span>
        </button>

        <button
          type="button"
          role="menuitem"
          onClick={() => triggerCopy(copyValueText)}
          className="w-full px-3 py-1.5 text-start flex items-center justify-between gap-2 text-slate-200 hover:bg-slate-800 focus:bg-slate-800 focus:outline-none cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span className="truncate">{tr(dict, "copyValue", "Copy Value")}</span>
          </span>
        </button>
      </div>
    </div>
  );
}
