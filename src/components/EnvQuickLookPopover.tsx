import { Copy, Eye, EyeOff, Globe2, Pencil, Sliders } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../i18n";
import { copyTextToClipboard } from "../services/tauriBridge";
import type { EnvironmentsFile, EnvVariable } from "../types/api";
import { SECRET_MASK } from "../utils/interpolation";

interface EnvQuickLookPopoverProps {
  dict: I18nDict;
  environments: EnvironmentsFile;
  onQuickSaveVar: (scope: "env" | "global", key: string, value: string) => Promise<void>;
  onOpenEnvModal: () => void;
  onNotify: (msg: string) => void;
}

export function EnvQuickLookPopover({
  dict,
  environments,
  onQuickSaveVar,
  onOpenEnvModal,
  onNotify,
}: EnvQuickLookPopoverProps) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<{ scope: "env" | "global"; key: string; value: string } | null>(null);
  const [revealKey, setRevealKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setEditing(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); setEditing(null); }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const activeProfile =
    environments.profiles.find((p) => p.id === environments.activeId) ?? environments.profiles[0];
  const envVars = (activeProfile?.variables ?? []).filter((v) => v.key.trim());
  const globals = (environments.globals ?? []).filter((v) => v.key.trim());

  const commitEdit = async () => {
    if (!editing) return;
    const cur = editing;
    setEditing(null);
    await onQuickSaveVar(cur.scope, cur.key, cur.value);
  };

  const renderRows = (scope: "env" | "global", vars: EnvVariable[]) => {
    if (vars.length === 0) {
      return <div className="text-[11px] text-slate-500 py-1">{dict.emptyPlaceholder}</div>;
    }
    return (
      <div className="divide-y divide-slate-800/70">
        {vars.map((v) => {
          const rowId = `${scope}:${v.key}`;
          const isEdit = editing?.scope === scope && editing.key === v.key;
          const masked = v.secret && revealKey !== rowId;
          return (
            <div key={rowId} className="py-1.5 flex items-center gap-1.5 text-xs font-mono">
              <span className={`w-28 truncate shrink-0 ${v.enabled ? "text-indigo-400" : "text-slate-500 line-through"}`}>
                {v.key}
              </span>
              {isEdit ? (
                <input
                  value={editing.value}
                  onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                  onBlur={() => void commitEdit()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void commitEdit();
                    if (e.key === "Escape") setEditing(null);
                  }}
                  autoFocus
                  className="flex-1 min-w-0 px-1.5 py-0.5 rounded border border-indigo-500 bg-slate-950 text-slate-100 outline-none"
                />
              ) : (
                <span className="flex-1 min-w-0 truncate text-slate-200">
                  {masked ? SECRET_MASK : (v.value || dict.emptyPlaceholder)}
                </span>
              )}
              <div className="flex items-center gap-0.5 shrink-0">
                {v.secret && (
                  <button
                    type="button"
                    onClick={() => setRevealKey(revealKey === rowId ? null : rowId)}
                    className="p-0.5 text-slate-500 hover:text-slate-200 cursor-pointer"
                    aria-label={dict.revealSecret}
                  >
                    {masked ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditing({ scope, key: v.key, value: v.value })}
                  title={dict.quickEditVar}
                  className="p-0.5 text-slate-500 hover:text-indigo-400 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void copyTextToClipboard(`{{${v.key}}}`).then(() => onNotify(dict.copied));
                  }}
                  title={`Copy {{${v.key}}}`}
                  className="p-0.5 text-slate-500 hover:text-emerald-400 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={dict.envQuickLook}
        aria-label={dict.envQuickLook}
        aria-expanded={open}
        className={`px-1.5 py-1 border-s border-slate-700 text-xs cursor-pointer flex items-center ${
          open ? "bg-indigo-950 text-indigo-300" : "text-slate-400 hover:text-indigo-400 hover:bg-slate-800"
        }`}
      >
        <Eye className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div className="absolute end-0 top-9 z-50 w-96 max-w-[92vw] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-100">{dict.envQuickLook}</span>
            <button
              type="button"
              onClick={() => { setOpen(false); onOpenEnvModal(); }}
              className="text-[11px] text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <Sliders className="w-3 h-3" />
              <span>{dict.envManageAll}</span>
            </button>
          </div>

          <div className="max-h-96 overflow-y-auto p-3 space-y-3">
            <section>
              <div className="text-[11px] font-semibold text-indigo-300 mb-1 flex items-center justify-between">
                <span>{activeProfile?.name ?? dict.environments}</span>
                <span className="font-mono text-slate-500">{envVars.length}</span>
              </div>
              {renderRows("env", envVars)}
            </section>

            <section className="pt-2 border-t border-slate-800">
              <div className="text-[11px] font-semibold text-emerald-400 mb-1 flex items-center justify-between">
                <span className="inline-flex items-center gap-1">
                  <Globe2 className="w-3 h-3" />
                  <span>{dict.envGlobalsTab}</span>
                </span>
                <span className="font-mono text-slate-500">{globals.length}</span>
              </div>
              {renderRows("global", globals)}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
