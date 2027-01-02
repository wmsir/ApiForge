import { Code2, Plus, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import type { EnvVariable, HttpRequestSpec } from "../../types/api";
import { SCRIPT_SNIPPETS } from "../../utils/scriptSnippets";
import { CodeEditorPro } from "./CodeEditorPro";

interface ScriptsEditorProps {
  dict: I18nDict;
  locale: Locale;
  request: HttpRequestSpec;
  envVariables?: EnvVariable[];
  onChange: (next: HttpRequestSpec) => void;
}

export function ScriptsEditor({ dict, locale, request, envVariables = [], onChange }: ScriptsEditorProps) {
  const [phase, setPhase] = useState<"pre" | "post">("pre");
  const isZh = locale.startsWith("zh");

  const envMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const v of envVariables) { if (v.enabled && v.key.trim()) out[v.key.trim()] = v.value; }
    return out;
  }, [envVariables]);

  const code =
    phase === "pre" ? (request.preRequestScript ?? "") : (request.postResponseScript ?? "");

  const setCode = (next: string) => {
    if (phase === "pre") onChange({ ...request, preRequestScript: next });
    else onChange({ ...request, postResponseScript: next });
  };

  const insertSnippet = (snippetCode: string) => {
    const trimmed = code.trimEnd();
    setCode(trimmed ? `${trimmed}\n\n${snippetCode}` : snippetCode);
  };

  const snippets = SCRIPT_SNIPPETS.filter((s) => s.phase === phase);
  const preHasCode = Boolean(request.preRequestScript?.trim());
  const postHasCode = Boolean(request.postResponseScript?.trim());

  return (
    <div className="h-full flex flex-col gap-2.5 min-h-0">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
          <button
            type="button"
            onClick={() => setPhase("pre")}
            className={`px-2.5 py-1 text-xs rounded-md font-medium flex items-center gap-1.5 cursor-pointer ${
              phase === "pre" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <span>{dict.scriptPreRequest}</span>
            {preHasCode && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
          </button>
          <button
            type="button"
            onClick={() => setPhase("post")}
            className={`px-2.5 py-1 text-xs rounded-md font-medium flex items-center gap-1.5 cursor-pointer ${
              phase === "post" ? "bg-indigo-500 text-white" : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <span>{dict.scriptPostResponse}</span>
            {postHasCode && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
          </button>
        </div>

        <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
          <Code2 className="w-3.5 h-3.5 text-indigo-400" />
          <span>{dict.scriptCompatHint}</span>
        </span>
      </div>

      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 gap-2.5 min-h-0">
        <div className="xl:col-span-8 relative flex flex-col min-h-0">
          <CodeEditorPro
            dict={dict}
            value={code}
            onChange={setCode}
            language="javascript"
            envVars={envMap}
            minRows={11}
            placeholder={phase === "pre" ? dict.scriptPrePlaceholder : dict.scriptPostPlaceholder}
            className="flex-1 min-h-48"
          />
        </div>

        <div className="xl:col-span-4 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 flex flex-col gap-1.5 overflow-y-auto">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.scriptSnippetsTitle}</span>
          </div>
          {snippets.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => insertSnippet(s.code)}
              className="w-full px-2 py-1.5 rounded-md border border-slate-800 bg-slate-900/80 hover:border-indigo-500/60 hover:text-indigo-300 text-start text-[11px] text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3 h-3 text-indigo-400 shrink-0" />
              <span className="truncate">{isZh ? s.labelZh : s.labelEn}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
