import { Wand2 } from "lucide-react";
import { useState } from "react";
import { fmt, type I18nDict, type Locale } from "../../i18n";
import { extractQueryParamsFromUrl } from "../../hooks/workbenchHelpers";
import type { AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem } from "../../types/api";
import { COMMON_HEADER_NAMES, COMMON_HEADER_VALUES } from "../../utils/httpHeadersCatalog";
import { KeyValueEditor } from "../KeyValueEditor";
import { AssertionsEditor } from "./AssertionsEditor";
import { AuthEditor, BodyEditor } from "./AuthBodyEditors";
import { EndpointCommentsPanel } from "./EndpointCommentsPanel";
import { ExtractorsEditor } from "./ExtractorsEditor";
import { GraphqlEditor } from "./GraphqlEditor";
import { ScriptsEditor } from "./ScriptsEditor";

type TabId =
  | "params"
  | "headers"
  | "auth"
  | "body"
  | "graphql"
  | "scripts"
  | "assertions"
  | "extract"
  | "comments"
  | "settings";

interface RequestTabsProps {
  dict: I18nDict;
  locale?: Locale;
  collectionId?: string;
  request: HttpRequestSpec;
  envVariables?: EnvVariable[];
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onInspectJwt?: (token: string) => void;
  onNotify?: (msg: string) => void;
  onChange: (next: HttpRequestSpec) => void;
}

export function RequestTabs({
  dict,
  locale = "en",
  collectionId = "",
  request,
  envVariables = [],
  collectionAuth,
  collectionHeaders,
  onSaveEnvVar,
  onInspectJwt,
  onNotify,
  onChange,
}: RequestTabsProps) {
  const [tab, setTab] = useState<TabId>("params");
  const pathParams = request.pathParams ?? [];

  const paramsCount =
    pathParams.filter((p) => p.enabled).length + request.params.filter((p) => p.enabled).length;
  const scriptsCount =
    (request.preRequestScript?.trim() ? 1 : 0) + (request.postResponseScript?.trim() ? 1 : 0);

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: "params", label: dict.tabParams, count: paramsCount },
    { id: "headers", label: dict.tabHeaders, count: request.headers.filter((h) => h.enabled).length },
    { id: "auth", label: dict.tabAuth },
    { id: "body", label: dict.tabBody },
    { id: "graphql", label: dict.tabGraphql },
    { id: "scripts", label: dict.tabScripts, count: scriptsCount },
    { id: "assertions", label: dict.tabAssertions, count: request.assertions.filter((a) => a.enabled).length },
    {
      id: "extract",
      label: dict.tabExtract,
      count: (request.extractors ?? []).filter((e) => e.enabled).length,
    },
    { id: "comments", label: (dict as Record<string, string>).tabComments || "Comments" },
    { id: "settings", label: dict.tabSettings },
  ];

  const updatePathParam = (idx: number, patch: Partial<KeyValueItem>) => {
    const next = pathParams.map((item, i) => (i === idx ? { ...item, ...patch } : item));
    onChange({ ...request, pathParams: next });
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-1 border-b border-slate-800 px-3 pt-1.5 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-2.5 py-1.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap flex items-center gap-1 cursor-pointer ${
              tab === t.id
                ? "border-indigo-500 text-indigo-400"
                : "border-transparent text-slate-400 hover:text-slate-100"
            }`}
          >
            <span>{t.label}</span>
            {t.count !== undefined && t.count > 0 && (
              <span className="text-[10px] px-1 rounded-full bg-indigo-950 text-indigo-400 font-mono">
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {tab === "params" && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
                <span>{dict.pathParamsTitle}</span>
                {pathParams.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-indigo-950 text-indigo-400 font-mono text-[10px]">
                    {pathParams.length}
                  </span>
                )}
              </div>
              {pathParams.length > 0 ? (
                <div className="space-y-1">
                  {pathParams.map((item, idx) => (
                    <div key={item.key} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        onChange={(e) => updatePathParam(idx, { enabled: e.target.checked })}
                        className="accent-indigo-500 cursor-pointer"
                      />
                      <span className="w-40 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-800 bg-slate-900 text-indigo-300 truncate shrink-0">
                        :{item.key}
                      </span>
                      <input
                        value={item.value}
                        onChange={(e) => updatePathParam(idx, { value: e.target.value })}
                        placeholder={dict.valueLabel}
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-slate-500">{dict.pathParamsEmptyHint}</div>
              )}
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-semibold text-slate-300">{dict.queryParamsTitle}</div>
                {request.url.includes("?") && (
                  <button
                    type="button"
                    onClick={() => {
                      const extracted = extractQueryParamsFromUrl(request.url, request.params);
                      if (extracted.added > 0) {
                        onChange({ ...request, url: extracted.cleanUrl, params: extracted.params });
                        onNotify?.(fmt(dict.toastExtractedParams, { count: extracted.added }));
                      }
                    }}
                    className="px-2 py-0.5 text-[11px] rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Wand2 className="w-3 h-3" />
                    <span>{dict.extractQueryParams}</span>
                  </button>
                )}
              </div>
              <KeyValueEditor
                items={request.params}
                onChange={(params) => onChange({ ...request, params })}
                keyPlaceholder={dict.keyLabel}
                valuePlaceholder={dict.valueLabel}
                addLabel={dict.addRow}
                removeLabel={dict.removeRow}
                bulkEditLabel={dict.bulkEdit}
                keyValueLabel={dict.keyValueEdit}
                bulkPlaceholder={dict.bulkEditPlaceholder}
              />
            </div>
          </div>
        )}

        {tab === "headers" && (
          <KeyValueEditor
            items={request.headers}
            onChange={(headers) => onChange({ ...request, headers })}
            keyPlaceholder={dict.headerNamePlaceholder}
            valuePlaceholder={dict.valueLabel}
            addLabel={dict.addRow}
            removeLabel={dict.removeRow}
            bulkEditLabel={dict.bulkEdit}
            keyValueLabel={dict.keyValueEdit}
            bulkPlaceholder={dict.bulkEditPlaceholder}
            keySuggestions={COMMON_HEADER_NAMES}
            valueSuggestions={COMMON_HEADER_VALUES}
          />
        )}

        {tab === "auth" && (
          <AuthEditor
            dict={dict}
            request={request}
            envVariables={envVariables}
            onSaveEnvVar={onSaveEnvVar}
            onInspectJwt={onInspectJwt}
            onNotify={onNotify}
            onChange={onChange}
          />
        )}

        {tab === "body" && <BodyEditor dict={dict} request={request} envVariables={envVariables} onChange={onChange} onNotify={onNotify} />}

        {tab === "graphql" && (
          <GraphqlEditor
            dict={dict}
            request={request}
            envVariables={envVariables}
            collectionAuth={collectionAuth}
            collectionHeaders={collectionHeaders}
            onChange={onChange}
            onNotify={onNotify}
          />
        )}

        {tab === "scripts" && (
          <ScriptsEditor dict={dict} locale={locale} request={request} envVariables={envVariables} onChange={onChange} />
        )}

        {tab === "assertions" && (
          <AssertionsEditor dict={dict} request={request} onChange={onChange} />
        )}

        {tab === "extract" && (
          <ExtractorsEditor dict={dict} request={request} onChange={onChange} />
        )}

        {tab === "comments" && (
          <EndpointCommentsPanel
            dict={dict}
            locale={locale}
            collectionId={collectionId}
            requestId={request.id}
            onNotify={onNotify ?? (() => undefined)}
          />
        )}

        {tab === "settings" && (
          <div className="space-y-4 max-w-xl">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-300">
                {dict.reqDescriptionLabel}
              </label>
              <textarea
                value={request.description ?? ""}
                onChange={(e) => onChange({ ...request, description: e.target.value })}
                rows={4}
                placeholder={dict.reqDescriptionPlaceholder}
                className="w-full p-2.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-slate-300">
                {dict.reqTimeoutLabel}
              </label>
              <input
                type="number"
                min={500}
                max={300000}
                step={500}
                value={request.timeoutMs}
                onChange={(e) =>
                  onChange({ ...request, timeoutMs: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-40 px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={request.followRedirects}
                  onChange={(e) => onChange({ ...request, followRedirects: e.target.checked })}
                  className="accent-indigo-500"
                />
                <span>{dict.followRedirects}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={request.verifyTls ?? true}
                  onChange={(e) => onChange({ ...request, verifyTls: e.target.checked })}
                  className="accent-indigo-500"
                />
                <span>{dict.reqVerifyTls}</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={request.useCookieJar ?? true}
                  onChange={(e) => onChange({ ...request, useCookieJar: e.target.checked })}
                  className="accent-indigo-500"
                />
                <span>{dict.reqUseCookieJar}</span>
              </label>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
