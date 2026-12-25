import { Eye, EyeOff, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { refreshOAuth2Token } from "../../services/v029Bridge";
import type { OAuth1AuthConfig, OAuth1SignatureMethod } from "../../types/v029";
import { loadOAuth2AutoRefresh, saveOAuth2AutoRefresh } from "../../utils/oauth2AutoRefresh";

const INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

const SIG_METHODS: readonly OAuth1SignatureMethod[] = ["HMAC-SHA1", "HMAC-SHA256", "PLAINTEXT"];

export interface OAuth1AuthFieldsProps {
  dict: I18nDict;
  value: OAuth1AuthConfig;
  onChange: (next: OAuth1AuthConfig) => void;
}

export function OAuth1AuthFields({ dict, value, onChange }: OAuth1AuthFieldsProps) {
  const sigMethod: OAuth1SignatureMethod =
    value.signatureMethod === "HMAC-SHA256" || value.signatureMethod === "PLAINTEXT"
      ? value.signatureMethod
      : "HMAC-SHA1";

  return (
    <div className="space-y-2 text-xs">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "authOAuth1ConsumerKey", "Consumer Key")}</span>
          <input value={value.consumerKey} onChange={(e) => onChange({ ...value, consumerKey: e.target.value })} placeholder="{{consumerKey}}" className={INPUT_CLS} />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "authOAuth1ConsumerSecret", "Consumer Secret")}</span>
          <input type="password" value={value.consumerSecret} onChange={(e) => onChange({ ...value, consumerSecret: e.target.value })} placeholder="{{consumerSecret}}" className={INPUT_CLS} />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "authOAuth1AccessToken", "Access Token")}</span>
          <input value={value.token} onChange={(e) => onChange({ ...value, token: e.target.value })} placeholder="{{oauthToken}}" className={INPUT_CLS} />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "authOAuth1TokenSecret", "Token Secret")}</span>
          <input type="password" value={value.tokenSecret} onChange={(e) => onChange({ ...value, tokenSecret: e.target.value })} placeholder="{{oauthTokenSecret}}" className={INPUT_CLS} />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "authOAuth1SigMethod", "Signature Method")}</span>
          <select value={sigMethod} onChange={(e) => onChange({ ...value, signatureMethod: e.target.value as OAuth1SignatureMethod })} aria-label={tr(dict, "authOAuth1SigMethod", "Signature Method")} className={INPUT_CLS}>
            {SIG_METHODS.map((m) => <option key={m} value={m} className="bg-slate-900">{m}</option>)}
          </select>
        </label>
        <label className="sm:col-span-2 space-y-1">
          <span className="block text-[11px] text-slate-400">{tr(dict, "authOAuth1Realm", "Realm (optional)")}</span>
          <input value={value.realm} onChange={(e) => onChange({ ...value, realm: e.target.value })} placeholder="https://api.example.com" className={INPUT_CLS} />
        </label>
      </div>

      <div className="text-[11px] text-slate-500">
        {tr(dict, "authOAuth1Hint", "Generates a per-request RFC 5849 OAuth 1.0a Authorization header with timestamp, nonce, and signature.")}
      </div>
    </div>
  );
}

export interface OAuth2RefreshBarProps {
  dict: I18nDict;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  initialRefreshToken?: string;
  expiresAtMs?: number | null;
  verifyTls?: boolean;
  onApplyToken: (accessToken: string, saveToEnv: boolean) => Promise<void> | void;
  onNotify?: (msg: string) => void;
}

export function OAuth2RefreshBar({
  dict,
  tokenUrl,
  clientId,
  clientSecret,
  scope = "",
  initialRefreshToken = "",
  expiresAtMs = null,
  verifyTls = true,
  onApplyToken,
  onNotify,
}: OAuth2RefreshBarProps) {
  const saved = loadOAuth2AutoRefresh("default");
  const [refreshToken, setRefreshToken] = useState(initialRefreshToken || saved?.refreshToken || "");
  const [autoRefresh, setAutoRefresh] = useState(Boolean(saved?.enabled));
  const [showToken, setShowToken] = useState(false);
  const [saveToEnv, setSaveToEnv] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (initialRefreshToken) setRefreshToken(initialRefreshToken);
  }, [initialRefreshToken]);

  const persistAutoCfg = (enabled: boolean, rt: string, exp: number | null) => {
    saveOAuth2AutoRefresh("default", {
      enabled,
      tokenUrl: tokenUrl.trim(),
      clientId: clientId.trim(),
      clientSecret,
      refreshToken: rt.trim(),
      scope: scope.trim(),
      expiresAtMs: exp,
      envVarName: "oauthAccessToken",
      verifyTls,
    });
  };

  const canRefresh =
    !busy && tokenUrl.trim().length > 0 && clientId.trim().length > 0 && refreshToken.trim().length > 0;

  const handleRefresh = async () => {
    if (!canRefresh) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await refreshOAuth2Token({
        tokenUrl: tokenUrl.trim(),
        clientId: clientId.trim(),
        clientSecret: clientSecret || undefined,
        refreshToken: refreshToken.trim(),
        scope: scope.trim() || undefined,
        verifyTls,
      });
      const nextRt = res.refreshToken || refreshToken.trim();
      const nextExp = res.expiresIn ? Date.now() + res.expiresIn * 1000 : null;
      if (res.refreshToken) setRefreshToken(res.refreshToken);
      if (autoRefresh) persistAutoCfg(true, nextRt, nextExp);
      await onApplyToken(res.accessToken, saveToEnv);
      onNotify?.(tr(dict, "oauth2RefreshDone", "OAuth 2.0 access token refreshed"));
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify?.(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="font-semibold text-slate-200 inline-flex items-center gap-1.5">
          <RefreshCw className="w-3.5 h-3.5 text-indigo-400" />
          <span>{tr(dict, "oauth2RefreshTitle", "OAuth 2.0 Refresh Token")}</span>
        </span>
        {(!tokenUrl.trim() || !clientId.trim()) && (
          <span className="text-[10px] text-amber-400">
            {tr(dict, "oauth2RefreshPrereq", "Requires Token URL & Client ID above")}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <input
            type={showToken ? "text" : "password"}
            value={refreshToken}
            onChange={(e) => setRefreshToken(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleRefresh(); } }}
            placeholder={tr(dict, "oauth2RefreshPlaceholder", "Paste refresh_token or {{refreshToken}}")}
            aria-label={tr(dict, "oauth2RefreshTitle", "OAuth 2.0 Refresh Token")}
            className={`${INPUT_CLS} pr-8`}
          />
          <button type="button" onClick={() => setShowToken((v) => !v)} aria-label={dict.revealSecret} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-indigo-400 cursor-pointer">
            {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        </div>
        <button type="button" disabled={!canRefresh} onClick={() => void handleRefresh()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer">
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          <span>{tr(dict, "oauth2RefreshBtn", "Refresh Token")}</span>
        </button>
      </div>

      <div className="flex items-center gap-4 flex-wrap">
        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
          <input type="checkbox" checked={saveToEnv} onChange={(e) => setSaveToEnv(e.target.checked)} className="accent-indigo-500" />
          <span>{dict.oauth2SaveToEnv}</span>
        </label>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300 cursor-pointer">
          <input
            type="checkbox"
            checked={autoRefresh}
            onChange={(e) => {
              setAutoRefresh(e.target.checked);
              persistAutoCfg(e.target.checked, refreshToken, expiresAtMs);
            }}
            className="accent-emerald-500"
          />
          <span>{tr(dict, "oauth2AutoRefreshLabel", "Auto-refresh on expiry / HTTP 401")}</span>
        </label>
      </div>

      {errMsg && (
        <div className="px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 text-[11px] font-mono break-all">
          {errMsg}
        </div>
      )}
    </div>
  );
}
