import { ChevronDown, ChevronRight, KeyRound } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import type { AuthConfig, EnvVariable, HttpRequestSpec } from "../../types/api";
import { AkamaiEdgeGridFields } from "./AkamaiEdgeGridFields";
import { AwsSigV4Fields } from "./AwsSigV4Fields";
import { DigestAuthFields, HawkAuthFields, NtlmAuthFields, OAuth2PkceSection } from "./ExtraAuthFields";
import { JwtBearerFields } from "./JwtBearerFields";
import { OAuth1AuthFields } from "./OAuth1AndRefreshFields";
import { OAuth2TokenPanel } from "./OAuth2TokenPanel";

interface AuthEditorProps {
  dict: I18nDict;
  request: HttpRequestSpec;
  onChange: (next: HttpRequestSpec) => void;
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
    else if (type === "jwt_bearer")
      onChange({
        ...request,
        auth: {
          type: "jwt_bearer",
          secret: "",
          algorithm: "HS256",
          payload: '{\n  "sub": "user_1"\n}',
          header_prefix: "Bearer",
          in_location: "header",
          query_param: "token",
        },
      });
    else if (type === "digest")
      onChange({ ...request, auth: { type: "digest", username: "", password: "", realm: "", algorithm: "MD5" } });
    else if (type === "hawk")
      onChange({ ...request, auth: { type: "hawk", id: "", key: "", algorithm: "sha256", ext: "" } });
    else if (type === "ntlm")
      onChange({ ...request, auth: { type: "ntlm", username: "", password: "", domain: "", workstation: "" } });
    else if (type === "oauth1")
      onChange({
        ...request,
        auth: {
          type: "oauth1", consumerKey: "", consumerSecret: "", token: "", tokenSecret: "",
          signatureMethod: "HMAC-SHA1", realm: "",
        },
      });
    else if (type === "akamai_edgegrid")
      onChange({
        ...request,
        auth: { type: "akamai_edgegrid", clientToken: "", clientSecret: "", accessToken: "", headersToSign: "" },
      });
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
    { kind: "jwt_bearer", label: dict.authJwtBearer },
    { kind: "oauth1", label: "OAuth 1.0a" },
    { kind: "akamai_edgegrid", label: "Akamai EdgeGrid" },
    { kind: "digest", label: "Digest" },
    { kind: "hawk", label: "Hawk" },
    { kind: "ntlm", label: "NTLM" },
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
            onChange={(e) => onChange({ ...request, auth: { type: "basic", username: e.target.value, password: auth.password } })}
            placeholder={dict.authUsername}
            className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
          <input
            type="password"
            value={auth.password}
            onChange={(e) => onChange({ ...request, auth: { type: "basic", username: auth.username, password: e.target.value } })}
            placeholder={dict.authPassword}
            className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
        </div>
      )}

      {auth.type === "api_key" && (
        <div className="grid grid-cols-3 gap-2">
          <input
            value={auth.key}
            onChange={(e) => onChange({ ...request, auth: { ...auth, key: e.target.value } })}
            placeholder="X-Api-Key"
            className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
          <input
            value={auth.value}
            onChange={(e) => onChange({ ...request, auth: { ...auth, value: e.target.value } })}
            placeholder="{{apiKey}}"
            className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          />
          <select
            value={auth.in_location}
            onChange={(e) => onChange({ ...request, auth: { ...auth, in_location: e.target.value === "query" ? "query" : "header" } })}
            className="px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none"
          >
            <option value="header">{dict.locationHeader}</option>
            <option value="query">{dict.locationQuery}</option>
          </select>
        </div>
      )}

      {auth.type === "aws_sigv4" && (
        <AwsSigV4Fields dict={dict} value={auth} onChange={(next) => onChange({ ...request, auth: next })} />
      )}

      {auth.type === "jwt_bearer" && (
        <JwtBearerFields dict={dict} value={auth} onChange={(next) => onChange({ ...request, auth: next })} />
      )}

      {auth.type === "digest" && (
        <DigestAuthFields dict={dict} value={auth} onChange={(next) => onChange({ ...request, auth: next })} />
      )}

      {auth.type === "hawk" && (
        <HawkAuthFields dict={dict} value={auth} onChange={(next) => onChange({ ...request, auth: next })} />
      )}

      {auth.type === "ntlm" && (
        <NtlmAuthFields dict={dict} value={auth} onChange={(next) => onChange({ ...request, auth: next })} />
      )}

      {auth.type === "oauth1" && (
        <OAuth1AuthFields dict={dict} value={auth} onChange={(next) => onChange({ ...request, auth: next })} />
      )}

      {auth.type === "akamai_edgegrid" && (
        <AkamaiEdgeGridFields dict={dict} auth={auth} onChange={(next) => onChange({ ...request, auth: next })} />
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
          <div className="space-y-3">
            <OAuth2TokenPanel
              dict={dict}
              envVariables={envVariables}
              verifyTls={request.verifyTls ?? true}
              onApplyToken={handleApplyOAuthToken}
              onNotify={onNotify}
            />
            <OAuth2PkceSection
              dict={dict}
              verifyTls={request.verifyTls ?? true}
              onApplyToken={handleApplyOAuthToken}
              onNotify={onNotify}
            />
          </div>
        )}
      </div>
    </div>
  );
}
