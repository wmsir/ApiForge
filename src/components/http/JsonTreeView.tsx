import { CheckCircle2, ChevronDown, ChevronRight, Copy, Plus } from "lucide-react";
import { useState, type MouseEvent } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import { suggestVarNameFromPath } from "../../utils/jsonPath";
import { JsonFieldActionMenu } from "./JsonFieldActionMenu";

const MAX_RENDER_ITEMS = 300;

interface JsonTreeViewProps {
  dict: I18nDict;
  data: unknown;
  onAddExtractor?: (expression: string, targetVar: string) => void;
  onAddAssertion?: (path: string, expected: string) => void;
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onNotify?: (msg: string) => void;
}

function buildChildPath(parentPath: string, key: string | number): string {
  if (typeof key === "number") return `${parentPath}[${key}]`;
  if (/^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)) return `${parentPath}.${key}`;
  return `${parentPath}[${JSON.stringify(key)}]`;
}

function formatScalar(value: unknown): { text: string; cls: string; raw: string } {
  if (value === null) return { text: "null", cls: "text-slate-500 italic", raw: "null" };
  if (typeof value === "string") {
    return { text: JSON.stringify(value), cls: "text-emerald-400", raw: value };
  }
  if (typeof value === "number") return { text: String(value), cls: "text-amber-400", raw: String(value) };
  if (typeof value === "boolean") return { text: String(value), cls: "text-sky-400", raw: String(value) };
  return { text: String(value), cls: "text-slate-300", raw: String(value) };
}

interface TreeNodeProps {
  dict: I18nDict;
  label?: string | number;
  value: unknown;
  path: string;
  depth: number;
  onAddExtractor?: (expression: string, targetVar: string) => void;
  onAddAssertion?: (path: string, expected: string) => void;
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onOpenContextMenu?: (path: string, value: unknown, e: MouseEvent) => void;
  onNotify?: (msg: string) => void;
}

function TreeNode({
  dict,
  label,
  value,
  path,
  depth,
  onAddExtractor,
  onAddAssertion,
  onSaveEnvVar,
  onOpenContextMenu,
  onNotify,
}: TreeNodeProps) {
  const isArr = Array.isArray(value);
  const isObj = Boolean(value) && typeof value === "object" && !isArr;
  const isContainer = isArr || isObj;
  const [open, setOpen] = useState(depth < 2);

  const copy = async (text: string) => {
    await copyTextToClipboard(text).catch(() => undefined);
    onNotify?.(dict.copied);
  };

  if (!isContainer) {
    const scalar = formatScalar(value);
    return (
      <div
        onContextMenu={(e) => onOpenContextMenu?.(path, value, e)}
        className="group flex items-center gap-1.5 py-0.5 px-1 rounded hover:bg-slate-800/60 font-mono text-xs"
      >
        <span className="w-3.5 shrink-0" />
        {label !== undefined && (
          <span className="text-indigo-400 shrink-0">
            {typeof label === "number" ? `[${label}]` : `${label}:`}
          </span>
        )}
        <span className={`break-all flex-1 min-w-0 ${scalar.cls}`}>{scalar.text}</span>
        <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex items-center gap-1 shrink-0 font-sans">
          <button
            type="button"
            title={dict.copyPath}
            onClick={() => void copy(path)}
            className="px-1.5 py-0.5 text-[10px] rounded bg-slate-900 border border-slate-700 text-slate-300 hover:border-indigo-500 cursor-pointer"
          >
            $
          </button>
          <button
            type="button"
            title={dict.copyValue}
            onClick={() => void copy(scalar.raw)}
            className="p-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 hover:border-indigo-500 cursor-pointer"
          >
            <Copy className="w-3 h-3" />
          </button>
          {onAddExtractor && (
            <button
              type="button"
              title={dict.addAsExtractor}
              onClick={() => onAddExtractor(path, suggestVarNameFromPath(path))}
              className="px-1.5 py-0.5 text-[10px] rounded bg-indigo-950 border border-indigo-500/40 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-0.5 cursor-pointer"
            >
              <Plus className="w-2.5 h-2.5" />
              <span>Var</span>
            </button>
          )}
          {onSaveEnvVar && (
            <button
              type="button"
              title={dict.applyToEnv}
              onClick={() => {
                const varName = suggestVarNameFromPath(path);
                void onSaveEnvVar(varName, scalar.raw, false).then(() =>
                  onNotify?.(`${varName} → ${dict.environments}`)
                );
              }}
              className="px-1.5 py-0.5 text-[10px] rounded bg-amber-950 border border-amber-500/40 text-amber-300 hover:bg-amber-500 hover:text-white cursor-pointer"
            >
              Set Env
            </button>
          )}
          {onAddAssertion && (
            <button
              type="button"
              title={dict.addAsAssertion}
              onClick={() => onAddAssertion(path, scalar.raw)}
              className="px-1.5 py-0.5 text-[10px] rounded bg-emerald-950 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-500 hover:text-white inline-flex items-center gap-0.5 cursor-pointer"
            >
              <CheckCircle2 className="w-2.5 h-2.5" />
              <span>Assert</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const entries: [string | number, unknown][] = isArr
    ? (value as unknown[]).map((v, i) => [i, v])
    : Object.entries(value as Record<string, unknown>);
  const shown = entries.slice(0, MAX_RENDER_ITEMS);
  const summary = isArr ? `Array(${entries.length})` : `Object{${entries.length}}`;

  return (
    <div className="font-mono text-xs">
      <div
        onContextMenu={(e) => onOpenContextMenu?.(path, value, e)}
        className="group flex items-center gap-1 py-0.5 px-1 rounded hover:bg-slate-800/60"
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
        >
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>
        {label !== undefined && (
          <span className="text-indigo-400 shrink-0">
            {typeof label === "number" ? `[${label}]` : `${label}:`}
          </span>
        )}
        <span className="text-slate-500 text-[11px]">{summary}</span>
        <div className="ms-auto opacity-0 group-hover:opacity-100 focus-within:opacity-100 flex items-center gap-1 font-sans">
          <button
            type="button"
            title={dict.copyPath}
            onClick={() => void copy(path)}
            className="px-1.5 py-0.5 text-[10px] rounded bg-slate-900 border border-slate-700 text-slate-300 hover:border-indigo-500 cursor-pointer"
          >
            {dict.copyPath}
          </button>
          <button
            type="button"
            title={dict.copyValue}
            onClick={() => void copy(JSON.stringify(value, null, 2))}
            className="p-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300 hover:border-indigo-500 cursor-pointer"
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>
      </div>
      {open && (
        <div className="ps-4 border-s border-slate-800/80 ms-2">
          {shown.map(([k, v]) => (
            <TreeNode
              key={String(k)}
              dict={dict}
              label={k}
              value={v}
              path={buildChildPath(path, k)}
              depth={depth + 1}
              onAddExtractor={onAddExtractor}
              onAddAssertion={onAddAssertion}
              onSaveEnvVar={onSaveEnvVar}
              onOpenContextMenu={onOpenContextMenu}
              onNotify={onNotify}
            />
          ))}
          {entries.length > MAX_RENDER_ITEMS && (
            <div className="py-1 px-2 text-[11px] font-sans text-amber-400">
              ... +{entries.length - MAX_RENDER_ITEMS} more items
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function JsonTreeView({
  dict,
  data,
  onAddExtractor,
  onAddAssertion,
  onSaveEnvVar,
  onNotify,
}: JsonTreeViewProps) {
  const [ctxMenu, setCtxMenu] = useState<{ path: string; rawValue: unknown; x: number; y: number } | null>(null);
  const handleContextMenu = (path: string, rawValue: unknown, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ path, rawValue, x: e.clientX, y: e.clientY });
  };
  return (
    <div className="flex-1 overflow-auto p-3">
      <TreeNode
        dict={dict}
        value={data}
        path="$"
        depth={0}
        onAddExtractor={onAddExtractor}
        onAddAssertion={onAddAssertion}
        onSaveEnvVar={onSaveEnvVar}
        onOpenContextMenu={handleContextMenu}
        onNotify={onNotify}
      />
      {ctxMenu && (
        <JsonFieldActionMenu
          dict={dict}
          path={ctxMenu.path}
          rawValue={ctxMenu.rawValue}
          x={ctxMenu.x}
          y={ctxMenu.y}
          onSetEnvVar={onSaveEnvVar ? (k, v) => { void onSaveEnvVar(k, v, false).then(() => onNotify?.(`${k} → ${dict.environments}`)); } : undefined}
          onAddAssertion={onAddAssertion}
          onAddExtractor={onAddExtractor}
          onCopy={() => onNotify?.(dict.copied)}
          onClose={() => setCtxMenu(null)}
        />
      )}
    </div>
  );
}
