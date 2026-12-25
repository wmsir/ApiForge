import { Plus, Save, Trash2 } from "lucide-react";
import type { I18nDict } from "../../i18n";
import type { KeyValueItem, RewriteMode, RewriteRule } from "../../types/api";

interface ProxyRewriteTabProps {
  dict: I18nDict;
  rules: RewriteRule[];
  onChange: (next: RewriteRule[]) => void;
  onSave: () => void;
}

const MODES: RewriteMode[] = [
  "redirect",
  "replace_request",
  "replace_response",
  "modify_request",
  "modify_response",
];

function kvToLines(items: KeyValueItem[]): string {
  return items.map((i) => `${i.key}: ${i.value}`).join("\n");
}

function linesToKv(raw: string): KeyValueItem[] {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const idx = l.indexOf(":");
      if (idx <= 0) return null;
      return { key: l.slice(0, idx).trim(), value: l.slice(idx + 1).trim(), enabled: true };
    })
    .filter((x): x is KeyValueItem => Boolean(x && x.key));
}

export function ProxyRewriteTab({ dict, rules, onChange, onSave }: ProxyRewriteTabProps) {
  const modeLabel = (m: RewriteMode) => {
    if (m === "redirect") return dict.proxyRwRedirect;
    if (m === "replace_request") return dict.proxyRwReplaceReq;
    if (m === "replace_response") return dict.proxyRwReplaceResp;
    if (m === "modify_request") return dict.proxyRwModifyReq;
    return dict.proxyRwModifyResp;
  };

  const addRule = () => {
    const next: RewriteRule = {
      id: `rw-${Date.now()}`,
      name: `Rewrite #${rules.length + 1}`,
      enabled: true,
      urlPattern: "*api.example.com*",
      method: "",
      mode: "modify_response",
      targetUrl: "",
      statusOverride: null,
      setHeaders: [],
      removeHeaders: [],
      setQuery: [],
      removeQuery: [],
      bodyReplacement: "",
      bodyFind: "",
      bodyReplace: "",
    };
    onChange([next, ...rules]);
  };

  const update = (id: string, patch: Partial<RewriteRule>) => {
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  return (
    <div className="flex-1 overflow-y-auto p-3 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-xs text-slate-400">{dict.proxyRewriteHint}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={addRule}
            className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-xs text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>{dict.proxyAddRule}</span>
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-3 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{dict.proxyApplyRules}</span>
          </button>
        </div>
      </div>

      {rules.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
          {dict.proxyNoRules}
        </div>
      ) : (
        <div className="space-y-3">
          {rules.map((r) => (
            <div key={r.id} className="p-3 rounded-xl border border-slate-800 bg-slate-900/60 space-y-2.5 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="checkbox"
                  checked={r.enabled}
                  onChange={(e) => update(r.id, { enabled: e.target.checked })}
                  className="accent-indigo-500 cursor-pointer"
                />
                <input
                  value={r.name}
                  onChange={(e) => update(r.id, { name: e.target.value })}
                  placeholder={dict.nameLabel}
                  className="w-40 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100 font-medium"
                />
                <select
                  value={r.mode}
                  onChange={(e) => update(r.id, { mode: e.target.value as RewriteMode })}
                  className="px-2 py-1 rounded border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 font-medium"
                >
                  {MODES.map((m) => (
                    <option key={m} value={m} className="bg-slate-900 text-slate-100">
                      {modeLabel(m)}
                    </option>
                  ))}
                </select>
                <select
                  value={r.method}
                  onChange={(e) => update(r.id, { method: e.target.value })}
                  className="px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-200"
                >
                  {["", "GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                    <option key={m || "ALL"} value={m} className="bg-slate-900">
                      {m || "ALL"}
                    </option>
                  ))}
                </select>
                <input
                  value={r.urlPattern}
                  onChange={(e) => update(r.id, { urlPattern: e.target.value })}
                  placeholder="URL wildcard (*api*) or /regex/"
                  className="flex-1 min-w-44 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => onChange(rules.filter((x) => x.id !== r.id))}
                  aria-label={dict.deleteRequest}
                  className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {r.mode === "redirect" && (
                <input
                  value={r.targetUrl}
                  onChange={(e) => update(r.id, { targetUrl: e.target.value })}
                  placeholder="https://target.example.com/v2/path"
                  className="w-full px-2.5 py-1.5 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                />
              )}

              {(r.mode === "replace_response" || r.mode === "modify_response") && (
                <div className="flex items-center gap-2">
                  <label className="text-slate-400">{dict.mockStatus}</label>
                  <input
                    type="number"
                    placeholder="200"
                    value={r.statusOverride ?? ""}
                    onChange={(e) =>
                      update(r.id, { statusOverride: e.target.value ? Number(e.target.value) : null })
                    }
                    className="w-24 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
                  />
                </div>
              )}

              {r.mode !== "redirect" && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <textarea
                    rows={3}
                    value={kvToLines(r.setHeaders)}
                    onChange={(e) => update(r.id, { setHeaders: linesToKv(e.target.value) })}
                    placeholder="Set Headers (Header-Name: value)"
                    className="p-2 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100"
                  />
                  {r.mode === "replace_request" || r.mode === "replace_response" ? (
                    <textarea
                      rows={3}
                      value={r.bodyReplacement}
                      onChange={(e) => update(r.id, { bodyReplacement: e.target.value })}
                      placeholder='{"ok": true}'
                      className="p-2 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100"
                    />
                  ) : (
                    <div className="space-y-1.5">
                      <input
                        value={r.removeHeaders.join(", ")}
                        onChange={(e) =>
                          update(r.id, {
                            removeHeaders: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                          })
                        }
                        placeholder="Remove headers (comma separated)"
                        className="w-full px-2 py-1 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100"
                      />
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          value={r.bodyFind}
                          onChange={(e) => update(r.id, { bodyFind: e.target.value })}
                          placeholder="Find text or /regex/"
                          className="px-2 py-1 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100"
                        />
                        <input
                          value={r.bodyReplace}
                          onChange={(e) => update(r.id, { bodyReplace: e.target.value })}
                          placeholder="Replace with"
                          className="px-2 py-1 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
