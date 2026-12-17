import { Check, Copy, Save, Send } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { EnvVariable, HttpRequestSpec, HttpResponseData } from "../../types/api";
import { interpolatePreviewUrl } from "../../utils/interpolation";
import { RequestTabs } from "./RequestTabs";
import { ResponsePanel } from "./ResponsePanel";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

interface HttpWorkbenchProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  envVariables: EnvVariable[];
  response: HttpResponseData | null;
  error: string | null;
  loading: boolean;
  onChange: (next: HttpRequestSpec) => void;
  onSend: () => void;
  onSave: () => void;
  onCopyCurl: () => Promise<void>;
}

export function HttpWorkbench({
  dict,
  request,
  envVariables,
  response,
  error,
  loading,
  onChange,
  onSend,
  onSave,
  onCopyCurl,
}: HttpWorkbenchProps) {
  const [copied, setCopied] = useState(false);

  const previewUrl = useMemo(
    () => interpolatePreviewUrl(request.url, request.params, envVariables),
    [request.url, request.params, envVariables]
  );

  const handleCopy = async () => {
    await onCopyCurl();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="p-3 border-b border-slate-800 bg-slate-900/70 space-y-2">
        <div className="flex items-center gap-2">
          <input
            value={request.name}
            onChange={(e) => onChange({ ...request, name: e.target.value })}
            className="px-2 py-1 text-xs font-medium rounded border border-transparent hover:border-slate-700 focus:border-indigo-500 bg-transparent text-slate-200 outline-none w-52"
          />
          <div className="flex-1 text-[11px] font-mono text-slate-500 truncate">
            {dict.resolvedPreview}: <span className="text-slate-300">{previewUrl}</span>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? dict.copied : dict.copyCurl}</span>
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-2.5 py-1 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.save}</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={request.method}
            onChange={(e) => onChange({ ...request, method: e.target.value })}
            className="h-9 px-2.5 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono font-bold text-indigo-400 outline-none focus:border-indigo-500 cursor-pointer"
          >
            {METHODS.map((m) => (
              <option key={m} value={m} className="bg-slate-900">
                {m}
              </option>
            ))}
          </select>
          <input
            value={request.url}
            onChange={(e) => onChange({ ...request, url: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && onSend()}
            placeholder="https://api.example.com/v1/resource"
            className="h-9 flex-1 px-3 rounded-lg border border-slate-700 bg-slate-950 text-xs font-mono text-slate-100 outline-none focus:border-indigo-500"
          />
          <button
            type="button"
            disabled={loading}
            onClick={onSend}
            className="h-9 px-4 rounded-lg bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{loading ? dict.sending : dict.send}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 grid grid-rows-2 lg:grid-rows-1 lg:grid-cols-2 min-h-0 divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
        <div className="flex flex-col min-h-0 bg-slate-900/40">
          <RequestTabs dict={dict} request={request} onChange={onChange} />
        </div>
        <div className="flex flex-col min-h-0 bg-slate-950/40">
          <ResponsePanel dict={dict} response={response} error={error} loading={loading} />
        </div>
      </div>
    </div>
  );
}
