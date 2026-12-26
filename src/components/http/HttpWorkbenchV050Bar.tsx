import { useEffect, useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { listWorkspaceAssets, saveWorkspaceAsset } from "../../services/v028Bridge";
import type { EndpointStatusTag, HttpRequestSpec, HttpResponseData } from "../../types/api";
import type { EndpointLifecycleStatus, EndpointRevision, SchemaModelDef } from "../../types/v050";
import { AiAssistantModal } from "../modals/AiAssistantModal";
import { SchemaModelsModal } from "../modals/SchemaModelsModal";
import { EndpointLifecycleBar } from "./EndpointLifecycleBar";

export interface HttpWorkbenchV050BarProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  response: HttpResponseData | null;
  onChange: (next: HttpRequestSpec) => void;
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
  dict, request, response, onChange, onNotify,
}: HttpWorkbenchV050BarProps) {
  const [revisions, setRevisions] = useState<EndpointRevision[]>([]);
  const [models, setModels] = useState<SchemaModelDef[]>([]);
  const [showModels, setShowModels] = useState(false);
  const [showAi, setShowAi] = useState(false);

  useEffect(() => {
    void listWorkspaceAssets<EndpointRevision>("endpoint_revisions")
      .then((rows) => setRevisions(rows.filter((r) => Boolean(r && r.id && r.requestId))))
      .catch(() => undefined);
    void listWorkspaceAssets<SchemaModelDef>("schema_models")
      .then((rows) => setModels(rows.filter((m) => Boolean(m && m.id && m.name))))
      .catch(() => undefined);
  }, []);

  const reqRevisions = useMemo(
    () => revisions.filter((r) => r.requestId === request.id).sort((a, b) => b.timestampMs - a.timestampMs),
    [revisions, request.id]
  );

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
    for (const m of next) {
      void saveWorkspaceAsset("schema_models", m.id, m).catch(() => undefined);
    }
    onNotify((dict as Record<string, string>).schemaModelsSaved || "Schema models saved");
  };

  return (
    <>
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

      {showModels && (
        <SchemaModelsModal
          dict={dict}
          models={models}
          sampleJson={response?.body}
          onSaveModels={handleSaveModels}
          onClose={() => setShowModels(false)}
        />
      )}

      <AiAssistantModal
        open={showAi}
        onClose={() => setShowAi(false)}
        dict={dict}
        activeRequest={request}
        activeResponse={response}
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
