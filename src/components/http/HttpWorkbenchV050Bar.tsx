import { Columns2, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import type { CollectionFile, EndpointStatusTag, EnvVariable, HttpRequestSpec, HttpResponseData } from "../../types/api";
import type { EndpointLifecycleStatus, EndpointRevision, SchemaModelDef } from "../../types/v050";
import type { TrashedItem } from "../../types/v080";
import { AiAssistantModal } from "../modals/AiAssistantModal";
import { SchemaModelsModal } from "../modals/SchemaModelsModal";
import { TrashAndBatchModal } from "../modals/TrashAndBatchModal";
import { ApiCasesBar, type ApiCaseCategory, type ApiEndpointCaseItem } from "./ApiCasesBar";
import { EndpointLifecycleBar } from "./EndpointLifecycleBar";
import { SplitCompareDrawer, type SplitCompareSnapshot } from "./SplitCompareDrawer";

export interface HttpWorkbenchV050BarProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  response: HttpResponseData | null;
  activeCollection?: CollectionFile | null;
  envVariables?: EnvVariable[];
  onChange: (next: HttpRequestSpec) => void;
  onRestoreTrashItem?: (item: TrashedItem) => void;
  onApplyBatchRequests?: (updatedRequests: HttpRequestSpec[], changedCount: number) => void;
  onNotify: (msg: string) => void;
}

function toLifecycle(tag?: EndpointStatusTag): EndpointLifecycleStatus {
  if (tag === "completed") return "published";
  if (tag === "testing" || tag === "deprecated") return tag;
  return "developing";
}

function fromLifecycle(status: EndpointLifecycleStatus): EndpointStatusTag {
  return status === "published" ? "completed" : status;
}

export function HttpWorkbenchV050Bar({
  dict, request, response, activeCollection = null, envVariables = [], onChange, onRestoreTrashItem, onApplyBatchRequests, onNotify,
}: HttpWorkbenchV050BarProps) {
  const [revisions, setRevisions] = useState<EndpointRevision[]>([]);
  const [models, setModels] = useState<SchemaModelDef[]>([]);
  const [cases, setCases] = useState<ApiEndpointCaseItem[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<SplitCompareSnapshot[]>([]);
  const [showCompare, setShowCompare] = useState(false);
  const [showTrashBatch, setShowTrashBatch] = useState(false);
  const [leftSnap, setLeftSnap] = useState<SplitCompareSnapshot | null>(null);
  const [rightSnap, setRightSnap] = useState<SplitCompareSnapshot | null>(null);
  const [showModels, setShowModels] = useState(false);
  const [showAi, setShowAi] = useState(false);

  useEffect(() => {
    void listWorkspaceAssets<EndpointRevision>("endpoint_revisions")
      .then((rows) => setRevisions(rows.filter((r) => Boolean(r && r.id && r.requestId))))
      .catch(() => undefined);
    void listWorkspaceAssets<SchemaModelDef>("schema_models")
      .then((rows) => setModels(rows.filter((m) => Boolean(m && m.id && m.name))))
      .catch(() => undefined);
    try {
      const raw = localStorage.getItem("apiforge.endpointCases.v1");
      if (raw) {
        const parsed = JSON.parse(raw) as ApiEndpointCaseItem[];
        if (Array.isArray(parsed)) setCases(parsed);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!response) return;
    const snap: SplitCompareSnapshot = {
      id: `snap-${Date.now().toString(36)}`,
      label: `${request.method} ${request.name || request.url} (${response.status})`,
      method: request.method,
      url: request.url,
      status: response.status,
      statusText: response.statusText,
      durationMs: response.durationMs,
      sizeBytes: response.sizeBytes,
      body: response.body,
      headers: response.headers,
    };
    setSnapshots((prev) => {
      const next = [snap, ...prev].slice(0, 12);
      setRightSnap(snap);
      if (next.length >= 2) setLeftSnap((cur) => cur ?? next[1] ?? null);
      return next;
    });
  }, [response]);

  const reqRevisions = useMemo(
    () => revisions.filter((r) => r.requestId === request.id).sort((a, b) => b.timestampMs - a.timestampMs),
    [revisions, request.id]
  );
  const endpointCases = useMemo(() => cases.filter((c) => c.endpointId === request.id), [cases, request.id]);

  const handleSaveSnapshot = (note: string) => {
    const rev: EndpointRevision = {
      id: `rev-${request.id}-${Date.now().toString(36)}`,
      requestId: request.id,
      timestampMs: Date.now(),
      author: "local",
      note: note.trim() || `${request.method} ${request.url}`,
      snapshot: structuredClone(request),
    };
    setRevisions((prev) => [rev, ...prev]);
    void saveWorkspaceAsset("endpoint_revisions", rev.id, rev).catch(() => undefined);
    onNotify((dict as Record<string, string>).lifecycleSnapshotSaved || "Endpoint snapshot saved");
  };

  const handleSaveModels = (next: SchemaModelDef[]) => {
    setModels(next);
    for (const m of next) void saveWorkspaceAsset("schema_models", m.id, m).catch(() => undefined);
    onNotify((dict as Record<string, string>).schemaModelsSaved || "Schema models saved");
  };

  const persistCases = (next: ApiEndpointCaseItem[]) => {
    try { localStorage.setItem("apiforge.endpointCases.v1", JSON.stringify(next)); } catch { /* ignore */ }
  };

  const handleSaveNewCase = (draft: { name: string; category: ApiCaseCategory }) => {
    const item: ApiEndpointCaseItem = {
      id: `case-${request.id}-${Date.now().toString(36)}`,
      endpointId: request.id,
      name: draft.name,
      category: draft.category,
      method: request.method,
      url: request.url,
      headers: structuredClone(request.headers),
      queryParams: structuredClone(request.params),
      body: request.body.mode === "json" || request.body.mode === "raw" ? request.body.content : undefined,
      updatedAtMs: Date.now(),
    };
    setCases((prev) => { const next = [item, ...prev]; persistCases(next); return next; });
    setActiveCaseId(item.id);
    onNotify(`Saved case: ${item.name}`);
  };

  const handleDeleteCase = (id: string) => {
    setCases((prev) => { const next = prev.filter((c) => c.id !== id); persistCases(next); return next; });
    if (activeCaseId === id) setActiveCaseId(null);
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex-1 min-w-0">
          <EndpointLifecycleBar
            dict={dict}
            request={request}
            status={toLifecycle(request.statusTag)}
            revisions={reqRevisions}
            onStatusChange={(st) => onChange({ ...request, statusTag: fromLifecycle(st) })}
            onSaveSnapshot={handleSaveSnapshot}
            onRestoreRevision={(rev) => {
              onChange({ ...structuredClone(rev.snapshot), id: request.id });
              onNotify((dict as Record<string, string>).lifecycleRestored || "Restored snapshot");
            }}
            onOpenSchemaModels={() => setShowModels(true)}
            onOpenAiAssistant={() => setShowAi(true)}
          />
        </div>
        <button
          type="button"
          onClick={() => setShowCompare(true)}
          className="px-2 py-1 rounded-md border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-slate-300 hover:text-indigo-300 text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <Columns2 className="w-3.5 h-3.5" />
          <span>{(dict as Record<string, string>).splitCompareBtn || "Split Diff"}</span>
        </button>
        <button
          type="button"
          onClick={() => setShowTrashBatch(true)}
          className="px-2 py-1 mr-2 rounded-md border border-slate-700 bg-slate-900 hover:border-indigo-500/60 text-slate-300 hover:text-indigo-300 text-[11px] inline-flex items-center gap-1 cursor-pointer shrink-0"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{(dict as Record<string, string>).trashBatchBtn || "Trash / Batch"}</span>
        </button>
      </div>

      <ApiCasesBar
        dict={dict}
        endpointId={request.id}
        cases={endpointCases}
        activeCaseId={activeCaseId}
        inheritanceLayers={[
          { scope: "collection", name: "Collection", authSummary: request.auth.type === "inherit" ? "Inherited" : "None", headersCount: 0, hasPreScript: false, hasTestScript: false },
          { scope: "request", name: request.name || request.url, authSummary: request.auth.type, headersCount: request.headers.filter((h) => h.enabled).length, hasPreScript: Boolean(request.preRequestScript?.trim()), hasTestScript: Boolean(request.postResponseScript?.trim()) },
        ]}
        onSelectCase={(item) => {
          setActiveCaseId(item.id);
          onChange({
            ...request,
            ...(item.method ? { method: item.method as HttpRequestSpec["method"] } : {}),
            ...(item.url ? { url: item.url } : {}),
            ...(item.headers ? { headers: structuredClone(item.headers) } : {}),
            ...(item.queryParams ? { params: structuredClone(item.queryParams) } : {}),
            ...(item.body !== undefined ? { body: { mode: "json", content: item.body } } : {}),
          });
        }}
        onSaveNewCase={handleSaveNewCase}
        onDeleteCase={handleDeleteCase}
      />

      {showModels && (
        <SchemaModelsModal
          dict={dict}
          models={models}
          sampleJson={response?.body}
          activeCol={activeCollection}
          envsJson={JSON.stringify(envVariables)}
          onSyncRequestBody={(bodyJson) => {
            onChange({ ...request, body: { mode: "json", content: bodyJson } });
            onNotify((dict as Record<string, string>).schemaSyncedBody || "Synced schema sample to request body");
          }}
          onApplyAssertions={(rules) => {
            const appended = rules.map((r, idx) => ({
              id: `sa-${Date.now().toString(36)}-${idx}`,
              kind: "json_field_exists" as const,
              target: r.path || r.target,
              expected: r.expected,
              enabled: true,
            }));
            onChange({ ...request, assertions: [...request.assertions, ...appended] });
            onNotify(`Added ${appended.length} schema assertion(s)`);
          }}
          onSaveModels={handleSaveModels}
          onClose={() => setShowModels(false)}
        />
      )}

      <TrashAndBatchModal
        dict={dict}
        open={showTrashBatch}
        activeCollection={activeCollection}
        onRestoreItem={onRestoreTrashItem}
        onApplyBatch={onApplyBatchRequests}
        onClose={() => setShowTrashBatch(false)}
        onNotify={onNotify}
      />

      <SplitCompareDrawer
        dict={dict}
        open={showCompare}
        left={leftSnap}
        right={rightSnap}
        snapshots={snapshots}
        onSelectLeft={setLeftSnap}
        onSelectRight={setRightSnap}
        onSwap={() => { setLeftSnap(rightSnap); setRightSnap(leftSnap); }}
        onClose={() => setShowCompare(false)}
      />

      <AiAssistantModal
        open={showAi}
        onClose={() => setShowAi(false)}
        dict={dict}
        activeRequest={request}
        activeResponse={response}
        onAddCases={(generated) => {
          const added: ApiEndpointCaseItem[] = generated.map((c, idx) => ({
            id: `ai-case-${Date.now().toString(36)}-${idx}`,
            endpointId: request.id,
            name: c.name || `AI Case ${idx + 1}`,
            category: (c.category as ApiCaseCategory) || "edge",
            method: c.method ?? request.method,
            url: c.url ?? request.url,
            body: c.body,
            updatedAtMs: Date.now(),
          }));
          setCases((prev) => { const next = [...added, ...prev]; persistCases(next); return next; });
          onNotify(`Added ${added.length} AI test case(s)`);
        }}
        onApplyRequest={(patch) => {
          onChange({ ...request, ...patch });
          onNotify((dict as Record<string, string>).aiAppliedRequest || "Applied AI request draft");
        }}
        onApplyPostScript={(script) => {
          const cur = (request.postResponseScript ?? "").trim();
          onChange({ ...request, postResponseScript: cur ? `${cur}\n\n${script}` : script });
          onNotify((dict as Record<string, string>).aiAppliedScript || "Appended AI test script");
        }}
      />
    </>
  );
}
