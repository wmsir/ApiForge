import { Eye, EyeOff, Trash2 } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type { EnvVariable } from "../../types/api";

interface EnvVarRowProps {
  dict: I18nDict;
  variable: EnvVariable;
  revealed: boolean;
  onToggleReveal: () => void;
  onChange: (patch: Partial<EnvVariable>) => void;
  onRemove: () => void;
}

export function EnvVarRow({
  dict,
  variable,
  revealed,
  onToggleReveal,
  onChange,
  onRemove,
}: EnvVarRowProps) {
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="checkbox"
        checked={variable.enabled}
        onChange={(e) => onChange({ enabled: e.target.checked })}
        className="accent-indigo-500"
      />
      <input
        value={variable.key}
        onChange={(e) => onChange({ key: e.target.value })}
        placeholder="baseUrl"
        className="w-40 px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
      />
      <div className="flex-1 flex items-center rounded border border-slate-700 bg-slate-950 overflow-hidden">
        <input
          type={variable.secret && !revealed ? "password" : "text"}
          value={variable.value}
          onChange={(e) => onChange({ value: e.target.value })}
          placeholder={dict.valueLabel}
          className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-transparent text-slate-100 outline-none"
        />
        {variable.secret && (
          <button
            type="button"
            onClick={onToggleReveal}
            aria-label={dict.revealSecret}
            className="px-2 text-slate-400 hover:text-indigo-400 cursor-pointer"
          >
            {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        )}
      </div>
      <label className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0 cursor-pointer">
        <input
          type="checkbox"
          checked={variable.secret}
          onChange={(e) => onChange({ secret: e.target.checked })}
          className="accent-amber-500"
        />
        <span>{dict.envSecret}</span>
      </label>
      <button
        type="button"
        onClick={onRemove}
        aria-label={dict.removeRow}
        className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
