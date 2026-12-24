import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useMemo } from "react";
import type { I18nDict } from "../../i18n";
import type { EnvVariable, HttpRequestSpec } from "../../types/api";
import { findTemplateVarRefs } from "../../utils/devTools";

interface VarChipsBarProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  envVariables: EnvVariable[];
  onOpenEnvModal?: () => void;
}

export function VarChipsBar({ dict, request, envVariables, onOpenEnvModal }: VarChipsBarProps) {
  const refs = useMemo(() => findTemplateVarRefs(request, envVariables), [request, envVariables]);
  if (refs.length === 0) return null;

  return (
    <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
      {refs.map((v) => (
        <button
          key={v.name}
          type="button"
          onClick={onOpenEnvModal}
          title={v.resolved ? `{{${v.name}}} = ${v.value}` : dict.unresolvedVarHint}
          className={`px-1.5 py-0.5 rounded-md border font-mono inline-flex items-center gap-1 cursor-pointer transition-colors ${
            v.resolved
              ? "bg-emerald-950/60 text-emerald-300 border-emerald-500/30 hover:border-emerald-400"
              : "bg-amber-950/70 text-amber-300 border-amber-500/40 hover:border-amber-400"
          }`}
        >
          {v.resolved ? (
            <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
          )}
          <span>{`{{${v.name}}}`}</span>
          {v.resolved && (
            <span className="text-slate-400 max-w-28 truncate">= {v.value}</span>
          )}
        </button>
      ))}
    </div>
  );
}
