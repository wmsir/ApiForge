import { BookOpen, FileCode2, Loader2, Search, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, sendHttpRequest } from "../../services/tauriBridge";
import type { AuthConfig, EnvVariable, HttpRequestSpec, KeyValueItem } from "../../types/api";
import {
  buildGraphqlOperationStub,
  INTROSPECTION_QUERY,
  parseIntrospectionResponse,
  type GraphqlFieldInfo,
  type GraphqlSchemaSummary,
} from "../../utils/graphqlSchema";
import { CodeEditorPro } from "./CodeEditorPro";
import { GraphqlDocsExplorer } from "./GraphqlDocsExplorer";

interface GraphqlEditorProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  envVariables: EnvVariable[];
  collectionAuth?: AuthConfig | null;
  collectionHeaders?: KeyValueItem[] | null;
  onChange: (next: HttpRequestSpec) => void;
  onNotify?: (msg: string) => void;
}

export function GraphqlEditor({
  dict,
  request,
  envVariables,
  collectionAuth,
  collectionHeaders,
  onChange,
  onNotify,
}: GraphqlEditorProps) {
  const [schema, setSchema] = useState<GraphqlSchemaSummary | null>(null);
  const [rawSchemaJson, setRawSchemaJson] = useState<string>("");
  const [introspecting, setIntrospecting] = useState(false);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const envMap = useMemo(() => {
    const out: Record<string, string> = {};
    for (const v of envVariables) { if (v.enabled && v.key.trim()) out[v.key.trim()] = v.value; }
    return out;
  }, [envVariables]);
  const graphqlFields = useMemo(
    () => [...(schema?.queries ?? []), ...(schema?.mutations ?? [])].map((f) => f.name),
    [schema]
  );

  const queryVal = request.body.mode === "graphql" ? request.body.query : "";
  const varsVal = request.body.mode === "graphql" ? request.body.variables : "{}";

  const setGql = (query: string, variables: string) => {
    onChange({
      ...request,
      method: "POST",
      body: { mode: "graphql", query, variables },
    });
  };

  const beautifyVars = () => {
    try {
      const parsed: unknown = JSON.parse(varsVal.trim() || "{}");
      setGql(queryVal, JSON.stringify(parsed, null, 2));
    } catch {
      onNotify?.(dict.jsonInvalid);
    }
  };

  const handleIntrospect = async () => {
    if (!request.url.trim() || introspecting) return;
    setIntrospecting(true);
    setSchemaOpen(true);
    try {
      const probe: HttpRequestSpec = {
        ...request,
        method: "POST",
        body: { mode: "graphql", query: INTROSPECTION_QUERY, variables: "{}" },
        assertions: [],
        extractors: [],
      };
      const res = await sendHttpRequest(probe, envVariables, collectionAuth, collectionHeaders);
      const parsed = parseIntrospectionResponse(res.body);
      if (!parsed) {
        onNotify?.(`HTTP ${res.status}: Introspection schema not found`);
      } else {
        setSchema(parsed);
        setRawSchemaJson(res.body);
        setDocsOpen(true);
      }
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    } finally {
      setIntrospecting(false);
    }
  };

  const q = filter.trim().toLowerCase();
  const filteredQueries = useMemo(
    () => (schema?.queries ?? []).filter((f) => !q || f.name.toLowerCase().includes(q)),
    [schema, q]
  );
  const filteredMutations = useMemo(
    () => (schema?.mutations ?? []).filter((f) => !q || f.name.toLowerCase().includes(q)),
    [schema, q]
  );

  const insertStub = (op: "query" | "mutation", field: GraphqlFieldInfo) => {
    const stub = buildGraphqlOperationStub(op, field);
    setGql(stub.query, stub.variables);
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={introspecting || !request.url.trim()}
            onClick={() => void handleIntrospect()}
            className="px-2.5 py-1 text-xs rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white disabled:opacity-40 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {introspecting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <BookOpen className="w-3.5 h-3.5" />
            )}
            <span>{introspecting ? dict.graphqlIntrospecting : dict.graphqlIntrospect}</span>
          </button>
          <button
            type="button"
            onClick={() => setDocsOpen((v) => !v)}
            className={`px-2 py-1 text-[11px] rounded-md border inline-flex items-center gap-1 cursor-pointer ${
              docsOpen ? "border-indigo-500 bg-indigo-500 text-white" : "border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60"
            }`}
          >
            <FileCode2 className="w-3 h-3" />
            <span>{(dict as Record<string, string>).gqlDocsTitle || "Docs Explorer"}</span>
          </button>
          {schema && (
            <button
              type="button"
              onClick={() => setSchemaOpen((v) => !v)}
              className="px-2 py-1 text-[11px] rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 cursor-pointer"
            >
              {dict.graphqlSchemaTitle} ({schema.queries.length}Q / {schema.mutations.length}M)
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={beautifyVars}
          className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 inline-flex items-center gap-1 cursor-pointer"
        >
          <Sparkles className="w-3 h-3" />
          <span>{dict.beautifyJson}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-slate-400">{dict.graphqlQueryLabel}</div>
          <CodeEditorPro
            dict={dict}
            value={queryVal}
            onChange={(val) => setGql(val, varsVal)}
            language="graphql"
            envVars={envMap}
            graphqlFields={graphqlFields}
            minRows={10}
            placeholder="query GetUser($id: ID!) { user(id: $id) { id name } }"
          />
        </div>
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-slate-400">{dict.graphqlVariablesLabel}</div>
          <CodeEditorPro
            dict={dict}
            value={varsVal}
            onChange={(val) => setGql(queryVal, val)}
            language="json"
            envVars={envMap}
            minRows={10}
            placeholder='{"id": "1"}'
          />
        </div>
      </div>

      {docsOpen && (
        <GraphqlDocsExplorer
          dict={dict}
          schemaJson={rawSchemaJson || undefined}
          onInsertOperation={(query, variablesJson) => setGql(query, variablesJson ?? varsVal)}
          onNotify={onNotify}
        />
      )}

      {schemaOpen && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-semibold text-slate-200">{dict.graphqlSchemaTitle}</span>
            <div className="flex items-center gap-1.5 px-2 py-1 rounded border border-slate-800 bg-slate-900">
              <Search className="w-3 h-3 text-slate-500" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter..."
                className="bg-transparent text-[11px] text-slate-200 outline-none w-36"
              />
            </div>
          </div>

          {!schema ? (
            <div className="text-[11px] text-slate-500 py-3 text-center">
              {introspecting ? dict.graphqlIntrospecting : dict.graphqlSchemaEmpty}
            </div>
          ) : (
            <div className="max-h-48 overflow-y-auto space-y-2 text-xs font-mono">
              {filteredQueries.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-sans font-semibold uppercase text-emerald-400">
                    Queries ({filteredQueries.length})
                  </div>
                  {filteredQueries.map((f) => (
                    <div
                      key={`q-${f.name}`}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-900/80 border border-slate-800/70"
                    >
                      <span className="truncate text-slate-200">
                        {f.name}
                        <span className="text-slate-500"> → {f.returnType}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => insertStub("query", f)}
                        className="px-1.5 py-0.5 text-[10px] font-sans rounded bg-indigo-950 text-indigo-300 border border-indigo-500/40 hover:bg-indigo-500 hover:text-white shrink-0 cursor-pointer"
                      >
                        {dict.graphqlInsertStub}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {filteredMutations.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-sans font-semibold uppercase text-amber-400">
                    Mutations ({filteredMutations.length})
                  </div>
                  {filteredMutations.map((f) => (
                    <div
                      key={`m-${f.name}`}
                      className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-900/80 border border-slate-800/70"
                    >
                      <span className="truncate text-slate-200">
                        {f.name}
                        <span className="text-slate-500"> → {f.returnType}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => insertStub("mutation", f)}
                        className="px-1.5 py-0.5 text-[10px] font-sans rounded bg-indigo-950 text-indigo-300 border border-indigo-500/40 hover:bg-indigo-500 hover:text-white shrink-0 cursor-pointer"
                      >
                        {dict.graphqlInsertStub}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
