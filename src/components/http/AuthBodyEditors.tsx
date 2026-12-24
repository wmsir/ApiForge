import { CheckCircle2, ChevronDown, ChevronRight, KeyRound, Minimize2, Sparkles, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { AuthConfig, BodyConfig, EnvVariable, HttpRequestSpec } from "../../types/api";
import { KeyValueEditor } from "../KeyValueEditor";
import { AwsSigV4Fields } from "./AwsSigV4Fields";
import { MultipartEditor } from "./MultipartEditor";
import { OAuth2TokenPanel } from "./OAuth2TokenPanel";

interface EditorProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  onChange: (next: HttpRequestSpec) => void;
}

interface AuthEditorProps extends EditorProps {
  envVariables?: EnvVariable[];
  onSaveEnvVar?: (key: string, value: string, secret: boolean) => Promise<void>;
  onInspectJwt?: (token: string) => void;
  onNotify?: (msg: string) => void;
}

export function AuthEditor({
  dict, request, onChange, envVariables = [], onSaveEnvVar, onInspectJwt, onNotify,
}: AuthEditorProps) {
  const [showOAuth2, setShowOAuth2] = useState(false);

  const setAuthType = (type: AuthConfig["type"]) => {
    if (type === "none") onChange({ ...request, auth: { type: "none" } });
    else if (type === "inherit") onChange({ ...request, auth: { type: "inherit" } });
    else if (type === "bearer") onChange({ ...request, auth: { type: "bearer", token: "" } });
    else if (type === "basic") onChange({ ...request, auth: { type: "basic", username: "", password: "" } });
    else if (type === "aws_sigv4")
      onChange({ ...request, auth: { type: "aws_sigv4", access_key: "", secret_key: "", region: "us-east-1", service: "execute-api", session_token: "" } });
    else onChange({ ...request, auth: { type: "api_key", key: "X-API-Key", value: "", in_location: "header" } });
  };

  const auth = request.auth;
  const authKinds: { kind: AuthConfig["type"]; label: string }[] = [
    { kind: "inherit", label: dict.authInherit },
    { kind: "none", label: dict.authNone },
    { kind: "bearer", label: dict.authBearer },
    { kind: "basic", label: dict.authBasic },
    { kind: "api_key", label: dict.authApiKey },
    { kind: "aws_sigv4", label: dict.authAwsSigV4 },
  ];

  const handleApplyOAuthToken = async (accessToken: string, saveToEnv: boolean) => {
    if (saveToEnv && onSaveEnvVar) {
      await onSaveEnvVar("oauthAccessToken", accessToken, true);
      onChange({ ...request, auth: { type: "bearer", token: "{{oauthAccessToken}}" } });
    } else {
      onChange({ ...request, auth: { type: "bearer", token: accessToken } });
    }
  };

  return (
    <div className="space-y-3 max-w-xl">
      <div className="flex gap-1.5 flex-wrap">
        {authKinds.map(({ kind, label }) => (
          <button
            key={kind}
            type="button"
            onClick={() => setAuthType(kind)}
            className={`px-2.5 py-1 rounded-md text-xs border cursor-pointer ${
              auth.type === kind
                ? "bg-indigo-500 text-white border-indigo-500"
                : "bg-slate-950 text-slate-300 border-slate-700"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {auth.type === "inherit" && (
        <div className="px-3 py-2 rounded-md border border-indigo-500/30 bg-indigo-950/30 text-xs text-indigo-300">
          {dict.authInherit} — {dict.collectionSettings}
        </div>
      )}

      {auth.type === "bearer" && (
        <div className="flex items-center gap-2">
          <input
            value={auth.token}
            onChange={(e) => onChange({ ...request, auth: { type: "bearer", token: e.target.value } })}
            placeholder="{{apiToken}}"
            className="flex-1 px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
          {onInspectJwt && auth.token.trim().length > 0 && (
            <button
              type="button"
              onClick={() => onInspectJwt(auth.token)}
              className="px-2.5 py-1.5 text-xs rounded-md border border-indigo-500/40 bg-indigo-950/60 text-indigo-300 hover:bg-indigo-500 hover:text-white shrink-0 cursor-pointer"
            >
              {dict.inspectJwt}
            </button>
          )}
        </div>
      )}

      {auth.type === "basic" && (
        <div className="grid grid-cols-2 gap-2">
          <input
            value={auth.username}
            onChange={(e) =>
              onChange({ ...request, auth: { type: "basic", username: e.target.value, password: auth.password } })
            }
            placeholder={dict.authUsername}
            className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
          <input
            type="password"
            value={auth.password}
            onChange={(e) =>
              onChange({ ...request, auth: { type: "basic", username: auth.username, password: e.target.value } })
            }
            placeholder={dict.authPassword}
            className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
        </div>
      )}

      {auth.type === "api_key" && (
        <div className="grid grid-cols-3 gap-2">
          <input
            value={auth.key}
            onChange={(e) =>
              onChange({ ...request, auth: { ...auth, key: e.target.value } })
            }
            placeholder="X-Api-Key"
            className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
          <input
            value={auth.value}
            onChange={(e) =>
              onChange({ ...request, auth: { ...auth, value: e.target.value } })
            }
            placeholder="{{apiKey}}"
            className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
          <select
            value={auth.in_location}
            onChange={(e) =>
              onChange({ ...request, auth: { ...auth, in_location: e.target.value === "query" ? "query" : "header" } })
            }
            className="px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          >
            <option value="header">{dict.locationHeader}</option>
            <option value="query">{dict.locationQuery}</option>
          </select>
        </div>
      )}

      {auth.type === "aws_sigv4" && (
        <AwsSigV4Fields
          dict={dict}
          value={auth}
          onChange={(next) => onChange({ ...request, auth: next })}
        />
      )}

      <div className="pt-1 border-t border-slate-800/80 space-y-2">
        <button
          type="button"
          aria-expanded={showOAuth2}
          onClick={() => setShowOAuth2((v) => !v)}
          className="text-xs font-medium text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1.5 cursor-pointer"
        >
          {showOAuth2 ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          <KeyRound className="w-3.5 h-3.5" />
          <span>{dict.authOauth2Helper}</span>
        </button>
        {showOAuth2 && (
          <OAuth2TokenPanel
            dict={dict}
            envVariables={envVariables}
            verifyTls={request.verifyTls ?? true}
            onApplyToken={handleApplyOAuthToken}
            onNotify={onNotify}
          />
        )}
      </div>
    </div>
  );
}

export function BodyEditor({ dict, request, onChange }: EditorProps) {
  const setBodyMode = (mode: BodyConfig["mode"]) => {
    if (mode === "none") onChange({ ...request, body: { mode: "none" } });
    else if (mode === "json") onChange({ ...request, body: { mode: "json", content: "{\n  \n}" } });
    else if (mode === "raw") onChange({ ...request, body: { mode: "raw", content: "", content_type: "text/plain" } });
    else if (mode === "form") onChange({ ...request, body: { mode: "form", fields: [] } });
    else if (mode === "multipart") onChange({ ...request, body: { mode: "multipart", fields: [] } });
  };

  const body = request.body;

  const jsonValidation = useMemo(() => {
    if (body.mode !== "json") return null;
    const trimmed = body.content.trim();
    if (!trimmed) return null;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return { valid: true as const, parsed };
    } catch {
      return { valid: false as const, parsed: null };
    }
  }, [body]);

  const formatJsonBody = (pretty: boolean) => {
    if (body.mode !== "json" || !jsonValidation?.valid) return;
    const formatted = pretty
      ? JSON.stringify(jsonValidation.parsed, null, 2)
      : JSON.stringify(jsonValidation.parsed);
    onChange({ ...request, body: { mode: "json", content: formatted } });
  };

  return (
    <div className="space-y-2.5 h-full flex flex-col">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex gap-1.5 flex-wrap">
          {(["none", "json", "form", "multipart", "raw"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setBodyMode(m)}
              className={`px-2.5 py-1 rounded-md text-xs border cursor-pointer ${
                body.mode === m
                  ? "bg-indigo-500 text-white border-indigo-500"
                  : "bg-slate-950 text-slate-300 border-slate-700"
              }`}
            >
              {m === "none" ? dict.bodyNone : m === "json" ? dict.bodyJson : m === "form" ? dict.bodyForm : m === "multipart" ? dict.bodyMultipart : dict.bodyRaw}
            </button>
          ))}
        </div>

        {body.mode === "json" && (
          <div className="flex items-center gap-1.5">
            {jsonValidation && (
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-medium inline-flex items-center gap-1 border ${
                  jsonValidation.valid
                    ? "bg-emerald-950/60 text-emerald-400 border-emerald-500/30"
                    : "bg-rose-950/60 text-rose-400 border-rose-500/30"
                }`}
              >
                {jsonValidation.valid ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : (
                  <XCircle className="w-3 h-3" />
                )}
                <span>{jsonValidation.valid ? dict.jsonValid : dict.jsonInvalid}</span>
              </span>
            )}
            <button
              type="button"
              disabled={!jsonValidation?.valid}
              onClick={() => formatJsonBody(true)}
              className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              <span>{dict.beautifyJson}</span>
            </button>
            <button
              type="button"
              disabled={!jsonValidation?.valid}
              onClick={() => formatJsonBody(false)}
              className="px-2 py-0.5 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 hover:text-indigo-400 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
            >
              <Minimize2 className="w-3 h-3" />
              <span>{dict.minifyJson}</span>
            </button>
          </div>
        )}
      </div>

      {body.mode === "json" && (
        <textarea
          value={body.content}
          onChange={(e) =>
            onChange({ ...request, body: { mode: "json", content: e.target.value } })
          }
          rows={10}
          className="w-full flex-1 p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500 resize-none"
          placeholder='{"key": "value"}'
        />
      )}

      {body.mode === "raw" && (
        <div className="space-y-2 flex-1 flex flex-col">
          <input
            value={body.content_type}
            onChange={(e) =>
              onChange({
                ...request,
                body: { mode: "raw", content: body.content, content_type: e.target.value },
              })
            }
            className="w-64 px-2.5 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100"
          />
          <textarea
            value={body.content}
            onChange={(e) =>
              onChange({
                ...request,
                body: { mode: "raw", content: e.target.value, content_type: body.content_type },
              })
            }
            rows={9}
            className="w-full flex-1 p-2.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none resize-none"
          />
        </div>
      )}

      {body.mode === "form" && (
        <KeyValueEditor
          items={body.fields}
          onChange={(fields) => onChange({ ...request, body: { mode: "form", fields } })}
          keyPlaceholder={dict.keyLabel}
          valuePlaceholder={dict.valueLabel}
          addLabel={dict.addRow}
          removeLabel={dict.removeRow}
          bulkEditLabel={dict.bulkEdit}
          keyValueLabel={dict.keyValueEdit}
          bulkPlaceholder={dict.bulkEditPlaceholder}
        />
      )}

      {body.mode === "multipart" && (
        <MultipartEditor
          dict={dict}
          fields={body.fields}
          onChange={(fields) => onChange({ ...request, body: { mode: "multipart", fields } })}
        />
      )}
    </div>
  );
}
