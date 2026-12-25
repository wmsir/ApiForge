import { Shield, X } from "lucide-react";
import { useId, useState } from "react";
import type { I18nDict } from "../../i18n";
import type { AuthConfig, CollectionFile, KeyValueItem } from "../../types/api";
import { AkamaiEdgeGridFields } from "../http/AkamaiEdgeGridFields";
import { AwsSigV4Fields } from "../http/AwsSigV4Fields";
import { DigestAuthFields, HawkAuthFields, NtlmAuthFields } from "../http/ExtraAuthFields";
import { JwtBearerFields } from "../http/JwtBearerFields";
import { OAuth1AuthFields } from "../http/OAuth1AndRefreshFields";
import { KeyValueEditor } from "../KeyValueEditor";

interface CollectionSettingsModalProps {
  dict: I18nDict;
  collection: CollectionFile;
  onSave: (next: CollectionFile) => Promise<void>;
  onClose: () => void;
}

type CollectionAuthType =
  | "none"
  | "bearer"
  | "basic"
  | "api_key"
  | "aws_sigv4"
  | "jwt_bearer"
  | "oauth1"
  | "akamai_edgegrid"
  | "digest"
  | "hawk"
  | "ntlm";

export function CollectionSettingsModal({
  dict,
  collection,
  onSave,
  onClose,
}: CollectionSettingsModalProps) {
  const titleId = useId();
  const [auth, setAuth] = useState<AuthConfig>(() =>
    collection.auth && collection.auth.type !== "inherit"
      ? structuredClone(collection.auth)
      : { type: "none" }
  );
  const [headers, setHeaders] = useState<KeyValueItem[]>(() =>
    structuredClone(collection.headers ?? [])
  );
  const [saving, setSaving] = useState(false);

  const setAuthType = (kind: CollectionAuthType) => {
    if (kind === "none") setAuth({ type: "none" });
    else if (kind === "bearer") setAuth({ type: "bearer", token: "" });
    else if (kind === "basic") setAuth({ type: "basic", username: "", password: "" });
    else if (kind === "aws_sigv4")
      setAuth({ type: "aws_sigv4", access_key: "", secret_key: "", region: "us-east-1", service: "execute-api", session_token: "" });
    else if (kind === "jwt_bearer")
      setAuth({ type: "jwt_bearer", secret: "", algorithm: "HS256", payload: '{\n  "sub": "user_1"\n}', header_prefix: "Bearer", in_location: "header", query_param: "token" });
    else if (kind === "digest")
      setAuth({ type: "digest", username: "", password: "", realm: "", algorithm: "MD5" });
    else if (kind === "hawk")
      setAuth({ type: "hawk", id: "", key: "", algorithm: "sha256", ext: "" });
    else if (kind === "ntlm")
      setAuth({ type: "ntlm", username: "", password: "", domain: "", workstation: "" });
    else if (kind === "oauth1")
      setAuth({ type: "oauth1", consumerKey: "", consumerSecret: "", token: "", tokenSecret: "", signatureMethod: "HMAC-SHA1", realm: "" });
    else if (kind === "akamai_edgegrid")
      setAuth({ type: "akamai_edgegrid", clientToken: "", clientSecret: "", accessToken: "", headersToSign: "" });
    else setAuth({ type: "api_key", key: "X-API-Key", value: "", in_location: "header" });
  };

  const authKinds: { kind: CollectionAuthType; label: string }[] = [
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

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ ...collection, auth, headers });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[84vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-indigo-400 shrink-0" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100 truncate">
              {dict.collectionSettings}
            </h3>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 truncate max-w-44">
              {collection.name}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.close}
            className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          <section className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-200">{dict.tabAuth}</div>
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

            {auth.type === "bearer" && (
              <input
                value={auth.token}
                onChange={(e) => setAuth({ type: "bearer", token: e.target.value })}
                placeholder="{{apiToken}}"
                className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
            )}

            {auth.type === "basic" && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={auth.username}
                  onChange={(e) => setAuth({ ...auth, username: e.target.value })}
                  placeholder={dict.authUsername}
                  className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <input
                  type="password"
                  value={auth.password}
                  onChange={(e) => setAuth({ ...auth, password: e.target.value })}
                  placeholder={dict.authPassword}
                  className="px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
              </div>
            )}

            {auth.type === "api_key" && (
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={auth.key}
                  onChange={(e) => setAuth({ ...auth, key: e.target.value })}
                  placeholder="X-Api-Key"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <input
                  value={auth.value}
                  onChange={(e) => setAuth({ ...auth, value: e.target.value })}
                  placeholder="{{apiKey}}"
                  className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <select
                  value={auth.in_location}
                  onChange={(e) =>
                    setAuth({
                      ...auth,
                      in_location: e.target.value === "query" ? "query" : "header",
                    })
                  }
                  className="px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                >
                  <option value="header">{dict.locationHeader}</option>
                  <option value="query">{dict.locationQuery}</option>
                </select>
              </div>
            )}
            {auth.type === "aws_sigv4" && (
              <AwsSigV4Fields dict={dict} value={auth} onChange={setAuth} />
            )}
            {auth.type === "jwt_bearer" && (
              <JwtBearerFields dict={dict} value={auth} onChange={setAuth} />
            )}
            {auth.type === "digest" && (
              <DigestAuthFields dict={dict} value={auth} onChange={setAuth} />
            )}
            {auth.type === "hawk" && (
              <HawkAuthFields dict={dict} value={auth} onChange={setAuth} />
            )}
            {auth.type === "ntlm" && (
              <NtlmAuthFields dict={dict} value={auth} onChange={setAuth} />
            )}
            {auth.type === "oauth1" && (
              <OAuth1AuthFields dict={dict} value={auth} onChange={setAuth} />
            )}
            {auth.type === "akamai_edgegrid" && (
              <AkamaiEdgeGridFields dict={dict} auth={auth} onChange={setAuth} />
            )}
          </section>

          <section className="space-y-2 pt-3 border-t border-slate-800">
            <div className="text-xs font-semibold text-slate-200">{dict.collectionSharedHeaders}</div>
            <KeyValueEditor
              items={headers}
              onChange={setHeaders}
              keyPlaceholder={dict.headerNamePlaceholder}
              valuePlaceholder={dict.valueLabel}
              addLabel={dict.addRow}
              removeLabel={dict.removeRow}
              bulkEditLabel={dict.bulkEdit}
              keyValueLabel={dict.keyValueEdit}
              bulkPlaceholder={dict.bulkEditPlaceholder}
            />
          </section>
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer"
          >
            {dict.cancel}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white font-semibold cursor-pointer"
          >
            {dict.saveChanges}
          </button>
        </div>
      </div>
    </div>
  );
}
