import { Check, Copy, Play } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard } from "../../services/tauriBridge";
import type { HttpRequestSpec, KeyValueItem } from "../../types/api";
import { methodBadgeClass, statusBadgeClass } from "../../utils/format";

interface RequestDocViewProps {
  dict: I18nDict;
  collectionName: string;
  request: HttpRequestSpec;
  onSwitchToDebug: () => void;
  onNotify: (msg: string) => void;
}

function buildEndpointMarkdown(req: HttpRequestSpec, collectionName: string): string {
  const lines: string[] = [
    `# ${req.name || "Untitled Request"}`,
    "",
    collectionName ? `> Collection: **${collectionName}**` : "",
    req.description?.trim() ? `\n${req.description.trim()}` : "",
    "",
    "```http",
    `${req.method.toUpperCase()} ${req.url}`,
    "```",
  ];
  const pushTable = (title: string, items: KeyValueItem[]) => {
    const active = items.filter((i) => i.enabled && i.key.trim());
    if (active.length === 0) return;
    lines.push("", `## ${title}`, "", "| Key | Value |", "|---|---|");
    for (const i of active) lines.push(`| \`${i.key}\` | \`${i.value}\` |`);
  };
  pushTable("Path Parameters", req.pathParams ?? []);
  pushTable("Query Parameters", req.params);
  pushTable("Headers", req.headers);
  if (req.body.mode === "json" && req.body.content.trim()) {
    lines.push("", "## Request Body (`application/json`)", "", "```json", req.body.content, "```");
  } else if (req.body.mode === "raw" && req.body.content.trim()) {
    lines.push("", `## Request Body (\`${req.body.content_type}\`)`, "", "```", req.body.content, "```");
  }
  if (req.examples && req.examples.length > 0) {
    lines.push("", "## Response Examples");
    for (const ex of req.examples) {
      lines.push("", `### ${ex.name} (HTTP ${ex.status})`, "", "```json", ex.body.slice(0, 4000), "```");
    }
  }
  return lines.filter((l, idx) => l !== "" || idx > 0).join("\n");
}

function DocTable({ title, items }: { title: string; items: KeyValueItem[] }) {
  const active = items.filter((i) => i.enabled && i.key.trim());
  if (active.length === 0) return null;
  return (
    <section className="space-y-1.5">
      <h4 className="text-xs font-semibold text-slate-200">{title}</h4>
      <div className="rounded-lg border border-slate-800 overflow-hidden">
        <table className="w-full text-xs font-mono border-collapse">
          <tbody>
            {active.map((i, idx) => (
              <tr key={`${i.key}-${idx}`} className="border-b last:border-b-0 border-slate-800/80 bg-slate-950/60">
                <td className="px-3 py-1.5 text-indigo-400 w-1/3 break-all">{i.key}</td>
                <td className="px-3 py-1.5 text-slate-200 break-all">{i.value || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function RequestDocView({
  dict,
  collectionName,
  request,
  onSwitchToDebug,
  onNotify,
}: RequestDocViewProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyDoc = async () => {
    await copyTextToClipboard(buildEndpointMarkdown(request, collectionName));
    setCopied(true);
    onNotify(dict.copied);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex-1 overflow-y-auto p-5 bg-slate-950/40">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex items-start justify-between gap-3 flex-wrap border-b border-slate-800 pb-4">
          <div className="space-y-1.5 min-w-0">
            <div className="text-[11px] text-slate-400">{collectionName}</div>
            <h2 className="text-lg font-bold text-slate-100">{request.name || dict.newRequest}</h2>
            <div className="flex items-center gap-2 font-mono text-xs flex-wrap">
              <span className={`px-2 py-0.5 rounded border font-bold ${methodBadgeClass(request.method)}`}>
                {request.method}
              </span>
              <code className="px-2.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-200 break-all">
                {request.url}
              </code>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleCopyDoc()}
              className="px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{dict.docCopyMarkdown}</span>
            </button>
            <button
              type="button"
              onClick={onSwitchToDebug}
              className="px-3 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              <span>{dict.modeDebug}</span>
            </button>
          </div>
        </div>

        {request.description?.trim() && (
          <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-wrap">
            {request.description}
          </p>
        )}

        <div className="text-xs text-slate-300 flex items-center gap-2 flex-wrap">
          <span className="font-semibold text-slate-200">{dict.tabAuth}:</span>
          <span className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-indigo-300">
            {request.auth.type}
          </span>
        </div>

        <DocTable title={dict.pathParamsTitle} items={request.pathParams ?? []} />
        <DocTable title={dict.queryParamsTitle} items={request.params} />
        <DocTable title={dict.tabHeaders} items={request.headers} />

        {request.body.mode !== "none" && (
          <section className="space-y-1.5">
            <h4 className="text-xs font-semibold text-slate-200">
              {dict.tabBody} ({request.body.mode})
            </h4>
            <pre className="p-3 rounded-lg border border-slate-800 bg-slate-950 text-xs font-mono text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
              {request.body.mode === "json" || request.body.mode === "raw"
                ? request.body.content
                : request.body.mode === "graphql"
                  ? request.body.query
                  : JSON.stringify(request.body.fields, null, 2)}
            </pre>
          </section>
        )}

        {request.examples && request.examples.length > 0 && (
          <section className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-200">
              {dict.respExamples} ({request.examples.length})
            </h4>
            {request.examples.map((ex) => (
              <div key={ex.id} className="rounded-lg border border-slate-800 bg-slate-950/80 overflow-hidden">
                <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-200">{ex.name}</span>
                  <span className={`font-mono px-1.5 py-0.5 rounded border text-[11px] ${statusBadgeClass(ex.status)}`}>
                    {ex.status} {ex.statusText}
                  </span>
                </div>
                <pre className="p-3 text-xs font-mono text-slate-300 overflow-x-auto whitespace-pre-wrap break-all max-h-60">
                  {ex.body}
                </pre>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
