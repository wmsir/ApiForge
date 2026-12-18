import { useState } from "react";
import type { I18nDict } from "../../i18n";
import type { HttpRequestSpec } from "../../types/api";
import { KeyValueEditor } from "../KeyValueEditor";
import { AssertionsEditor, AuthEditor, BodyEditor } from "./AuthBodyEditors";
import { ExtractorsEditor } from "./ExtractorsEditor";

type TabId = "params" | "headers" | "auth" | "body" | "graphql" | "assertions" | "extract";

interface RequestTabsProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  onChange: (next: HttpRequestSpec) => void;
}

export function RequestTabs({ dict, request, onChange }: RequestTabsProps) {
  const [tab, setTab] = useState<TabId>("params");

  const tabs: { id: TabId; label: string; count?: number }[] = [
    { id: "params", label: dict.tabParams, count: request.params.filter((p) => p.enabled).length },
    { id: "headers", label: dict.tabHeaders, count: request.headers.filter((h) => h.enabled).length },
    { id: "auth", label: dict.tabAuth },
    { id: "body", label: dict.tabBody },
    { id: "graphql", label: dict.tabGraphql },
    { id: "assertions", label: dict.tabAssertions, count: request.assertions.filter((a) => a.enabled).length },
    {
      id: "extract",
      label: dict.tabExtract,
      count: (request.extractors ?? []).filter((e) => e.enabled).length,
    },
  ];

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
          <KeyValueEditor
            items={request.params}
            onChange={(params) => onChange({ ...request, params })}
            keyPlaceholder={dict.keyLabel}
            valuePlaceholder={dict.valueLabel}
            addLabel={dict.addRow}
            removeLabel={dict.removeRow}
          />
        )}

        {tab === "headers" && (
          <KeyValueEditor
            items={request.headers}
            onChange={(headers) => onChange({ ...request, headers })}
            keyPlaceholder={dict.headerNamePlaceholder}
            valuePlaceholder={dict.valueLabel}
            addLabel={dict.addRow}
            removeLabel={dict.removeRow}
          />
        )}

        {tab === "auth" && <AuthEditor dict={dict} request={request} onChange={onChange} />}

        {tab === "body" && <BodyEditor dict={dict} request={request} onChange={onChange} />}

        {tab === "graphql" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-400">{dict.graphqlQueryLabel}</div>
              <textarea
                value={request.body.mode === "graphql" ? request.body.query : ""}
                onChange={(e) =>
                  onChange({
                    ...request,
                    method: "POST",
                    body: {
                      mode: "graphql",
                      query: e.target.value,
                      variables: request.body.mode === "graphql" ? request.body.variables : "{}",
                    },
                  })
                }
                rows={10}
                placeholder="query GetUser($id: ID!) { user(id: $id) { id name } }"
                className="w-full p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-400">{dict.graphqlVariablesLabel}</div>
              <textarea
                value={request.body.mode === "graphql" ? request.body.variables : "{}"}
                onChange={(e) =>
                  onChange({
                    ...request,
                    method: "POST",
                    body: {
                      mode: "graphql",
                      query: request.body.mode === "graphql" ? request.body.query : "",
                      variables: e.target.value,
                    },
                  })
                }
                rows={10}
                placeholder='{"id": "1"}'
                className="w-full p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
          </div>
        )}

        {tab === "assertions" && (
          <AssertionsEditor dict={dict} request={request} onChange={onChange} />
        )}

        {tab === "extract" && (
          <ExtractorsEditor dict={dict} request={request} onChange={onChange} />
        )}
      </div>
    </div>
  );
}
