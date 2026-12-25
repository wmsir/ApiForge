import { Copy, ExternalLink, KeyRound, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { oauth2PkceComplete, oauth2PkceStart } from "../../services/protocolBridge";
import { copyTextToClipboard, extractErrorMessage, openExternalUrl } from "../../services/tauriBridge";

const INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

export interface DigestAuthValue {
  type: "digest";
  username: string;
  password: string;
  realm: string;
  algorithm: string;
}

export interface DigestAuthFieldsProps {
  dict: I18nDict;
  value: DigestAuthValue;
  onChange: (next: DigestAuthValue) => void;
}

export function DigestAuthFields({ dict, value, onChange }: DigestAuthFieldsProps) {
  const alg = value.algorithm === "SHA-256" ? "SHA-256" : "MD5";
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input value={value.username} onChange={(e) => onChange({ ...value, username: e.target.value })} placeholder={dict.authUsername} className={INPUT_CLS} />
        <input type="password" value={value.password} onChange={(e) => onChange({ ...value, password: e.target.value })} placeholder={dict.authPassword} className={INPUT_CLS} />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <input value={value.realm} onChange={(e) => onChange({ ...value, realm: e.target.value })} placeholder={tr(dict, "authDigestRealm", "Realm (optional, auto-negotiated)")} className={`col-span-2 ${INPUT_CLS}`} />
        <select aria-label={tr(dict, "authDigestAlgorithm", "Digest Algorithm")} value={alg} onChange={(e) => onChange({ ...value, algorithm: e.target.value })} className={INPUT_CLS}>
          <option value="MD5">MD5</option>
          <option value="SHA-256">SHA-256</option>
        </select>
      </div>
      <div className="text-[11px] text-slate-500">
        {tr(dict, "authDigestHint", "Automatically responds to HTTP 401 Digest WWW-Authenticate challenges.")}
      </div>
    </div>
  );
}

export interface HawkAuthValue {
  type: "hawk";
  id: string;
  key: string;
  algorithm: string;
  ext: string;
}

export interface HawkAuthFieldsProps {
  dict: I18nDict;
  value: HawkAuthValue;
  onChange: (next: HawkAuthValue) => void;
}

export function HawkAuthFields({ dict, value, onChange }: HawkAuthFieldsProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input value={value.id} onChange={(e) => onChange({ ...value, id: e.target.value })} placeholder={tr(dict, "authHawkId", "Hawk Auth ID")} className={INPUT_CLS} />
        <input type="password" value={value.key} onChange={(e) => onChange({ ...value, key: e.target.value })} placeholder={tr(dict, "authHawkKey", "Hawk Auth Key")} className={INPUT_CLS} />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <select aria-label={tr(dict, "authHawkAlgorithm", "Hawk Algorithm")} value={value.algorithm || "sha256"} onChange={(e) => onChange({ ...value, algorithm: e.target.value })} className={INPUT_CLS}>
          <option value="sha256">sha256</option>
        </select>
        <input value={value.ext} onChange={(e) => onChange({ ...value, ext: e.target.value })} placeholder={tr(dict, "authHawkExt", "App Extra Data ext (optional)")} className={`col-span-2 ${INPUT_CLS}`} />
      </div>
      <div className="text-[11px] text-slate-500">
        {tr(dict, "authHawkHint", "Signs each request with a timestamp, nonce, and HMAC-SHA256 Hawk header.")}
      </div>
    </div>
  );
}

export interface NtlmAuthValue {
  type: "ntlm";
  username: string;
  password: string;
  domain: string;
  workstation: string;
}

export interface NtlmAuthFieldsProps {
  dict: I18nDict;
  value: NtlmAuthValue;
  onChange: (next: NtlmAuthValue) => void;
}

export function NtlmAuthFields({ dict, value, onChange }: NtlmAuthFieldsProps) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input value={value.username} onChange={(e) => onChange({ ...value, username: e.target.value })} placeholder={dict.authUsername} className={INPUT_CLS} />
        <input type="password" value={value.password} onChange={(e) => onChange({ ...value, password: e.target.value })} placeholder={dict.authPassword} className={INPUT_CLS} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input value={value.domain} onChange={(e) => onChange({ ...value, domain: e.target.value })} placeholder={tr(dict, "authNtlmDomain", "Domain (optional)")} className={INPUT_CLS} />
        <input value={value.workstation} onChange={(e) => onChange({ ...value, workstation: e.target.value })} placeholder={tr(dict, "authNtlmWorkstation", "Workstation (optional)")} className={INPUT_CLS} />
      </div>
      <div className="text-[11px] text-slate-500">
        {tr(dict, "authNtlmHint", "Performs NTLMv2 Type 1 / Type 2 / Type 3 challenge-response negotiation.")}
      </div>
    </div>
  );
}

export interface OAuth2PkceSectionProps {
  dict: I18nDict;
  verifyTls?: boolean;
  onApplyToken: (accessToken: string, saveToEnv: boolean) => Promise<void> | void;
  onNotify?: (msg: string) => void;
}

export function OAuth2PkceSection({
  dict,
  verifyTls = true,
  onApplyToken,
  onNotify,
}: OAuth2PkceSectionProps) {
  const [authorizeUrl, setAuthorizeUrl] = useState("");
  const [tokenUrl, setTokenUrl] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [scope, setScope] = useState("openid profile");
  const [saveToEnv, setSaveToEnv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [redirectUri, setRedirectUri] = useState<string | null>(null);
  const [authLaunchUrl, setAuthLaunchUrl] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const runIdRef = useRef(0);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
    };
  }, []);

  const canStart =
    !busy && authorizeUrl.trim().length > 0 && tokenUrl.trim().length > 0 && clientId.trim().length > 0;

  const handleStartFlow = async () => {
    if (!canStart) return;
    const runId = ++runIdRef.current;
    setBusy(true);
    setErrMsg(null);
    setRedirectUri(null);
    setAuthLaunchUrl(null);
    try {
      const started = await oauth2PkceStart({
        authorizeUrl: authorizeUrl.trim(),
        clientId: clientId.trim(),
        scope: scope.trim(),
      });
      if (runIdRef.current !== runId) return;
      setRedirectUri(started.redirectUri);
      setAuthLaunchUrl(started.authorizeUrl);
      await openExternalUrl(started.authorizeUrl);
      const tokenRes = await oauth2PkceComplete({
        sessionId: started.sessionId,
        tokenUrl: tokenUrl.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret || undefined,
        verifyTls,
      });
      if (runIdRef.current !== runId) return;
      await onApplyToken(tokenRes.accessToken, saveToEnv);
      onNotify?.(dict.oauth2TokenFetched);
    } catch (err) {
      if (runIdRef.current !== runId) return;
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify?.(msg);
    } finally {
      if (runIdRef.current === runId) setBusy(false);
    }
  };

  const handleCancelFlow = () => {
    runIdRef.current += 1;
    setBusy(false);
    setRedirectUri(null);
    setAuthLaunchUrl(null);
  };

  return (
    <div className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
          <KeyRound className="w-3.5 h-3.5 text-indigo-400" />
          <span>{tr(dict, "oauth2PkceTitle", "OAuth 2.0 Authorization Code + PKCE")}</span>
        </span>
        <span className="px-1.5 py-0.5 rounded border border-indigo-500/30 bg-indigo-950/50 text-[10px] font-mono text-indigo-300">
          PKCE S256
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "oauth2AuthorizeUrl", "Authorize Endpoint URL")}
          </span>
          <input value={authorizeUrl} onChange={(e) => setAuthorizeUrl(e.target.value)} placeholder="https://auth.example.com/oauth/authorize" className={INPUT_CLS} />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{dict.oauth2TokenUrl}</span>
          <input value={tokenUrl} onChange={(e) => setTokenUrl(e.target.value)} placeholder="https://auth.example.com/oauth/token" className={INPUT_CLS} />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{dict.oauth2ClientId}</span>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="client_id" className={INPUT_CLS} />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{dict.oauth2ClientSecret}</span>
          <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder={tr(dict, "oauth2PkceSecretOptional", "Optional for PKCE")} className={INPUT_CLS} />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{dict.oauth2Scope}</span>
          <input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="openid profile" className={INPUT_CLS} />
        </label>
      </div>

      {busy && redirectUri && (
        <div className="px-2.5 py-2 rounded border border-indigo-500/40 bg-indigo-950/40 text-indigo-200 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px]">
              {tr(dict, "oauth2PkceWaitingCallback", "Waiting for browser login callback...")}
            </span>
            <button type="button" onClick={handleCancelFlow} className="text-[11px] text-slate-300 hover:text-rose-300 inline-flex items-center gap-0.5 cursor-pointer">
              <X className="w-3 h-3" /><span>{dict.cancel}</span>
            </button>
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className="truncate text-emerald-300">{redirectUri}</span>
            {authLaunchUrl && (
              <button type="button" onClick={() => void copyTextToClipboard(authLaunchUrl).then(() => onNotify?.(dict.copied))} className="p-0.5 text-slate-300 hover:text-indigo-300 shrink-0 cursor-pointer" aria-label={dict.copyCode}>
                <Copy className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {errMsg && (
        <div className="px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 text-[11px] font-mono break-all">
          {errMsg}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
          <input type="checkbox" checked={saveToEnv} onChange={(e) => setSaveToEnv(e.target.checked)} className="accent-indigo-500" />
          <span>{dict.oauth2SaveToEnv}</span>
        </label>
        <button type="button" disabled={!canStart} onClick={() => void handleStartFlow()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
          <span>{busy ? tr(dict, "oauth2PkceWaitingBtn", "Waiting for Callback...") : tr(dict, "oauth2PkceStartBtn", "Start Browser Login")}</span>
        </button>
      </div>
    </div>
  );
}
