import { KeyRound, Loader2 } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, fetchOAuth2Token } from "../../services/tauriBridge";
import type { EnvVariable, OAuth2TokenRequest } from "../../types/api";
import { OAuth2RefreshBar } from "./OAuth1AndRefreshFields";
import { OAuth2SlotsPanel } from "./OAuth2SlotsPanel";

interface OAuth2TokenPanelProps {
  dict: I18nDict;
  envVariables: EnvVariable[];
  verifyTls: boolean;
  onApplyToken: (accessToken: string, saveToEnv: boolean) => Promise<void> | void;
  onNotify?: (msg: string) => void;
}

export function OAuth2TokenPanel({
  dict,
  envVariables,
  verifyTls,
  onApplyToken,
  onNotify,
}: OAuth2TokenPanelProps) {
  const [tokenUrl, setTokenUrl] = useState("");
  const [grantType, setGrantType] = useState<OAuth2TokenRequest["grantType"]>("client_credentials");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [scope, setScope] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saveToEnv, setSaveToEnv] = useState(false);
  const [lastRefreshToken, setLastRefreshToken] = useState("");
  const [lastExpiresAt, setLastExpiresAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const canFetch =
    !busy &&
    tokenUrl.trim().length > 0 &&
    clientId.trim().length > 0 &&
    (grantType === "client_credentials" || username.trim().length > 0);

  const handleFetch = async () => {
    if (!canFetch) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await fetchOAuth2Token({
        tokenUrl: tokenUrl.trim(),
        grantType,
        clientId: clientId.trim(),
        clientSecret,
        scope: scope.trim(),
        username: grantType === "password" ? username.trim() : "",
        password: grantType === "password" ? password : "",
        envVariables,
        verifyTls,
      });
      if (res.refreshToken) setLastRefreshToken(res.refreshToken);
      if (res.expiresIn) setLastExpiresAt(Date.now() + res.expiresIn * 1000);
      await onApplyToken(res.accessToken, saveToEnv);
      onNotify?.(dict.oauth2TokenFetched);
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify?.(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div className="sm:col-span-2 space-y-1">
          <label className="block text-[11px] text-slate-400">{dict.oauth2TokenUrl}</label>
          <input
            value={tokenUrl}
            onChange={(e) => setTokenUrl(e.target.value)}
            placeholder="https://auth.example.com/oauth/token"
            className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-400">{dict.oauth2GrantType}</label>
          <select
            value={grantType}
            onChange={(e) =>
              setGrantType(e.target.value === "password" ? "password" : "client_credentials")
            }
            className="w-full px-2 py-1.5 text-xs rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          >
            <option value="client_credentials">{dict.oauth2GrantClient}</option>
            <option value="password">{dict.oauth2GrantPassword}</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-400">{dict.oauth2ClientId}</label>
          <input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="{{clientId}}"
            className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[11px] text-slate-400">{dict.oauth2ClientSecret}</label>
          <input
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder="{{clientSecret}}"
            className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {grantType === "password" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="block text-[11px] text-slate-400">{dict.authUsername}</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={dict.authUsername}
              className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] text-slate-400">{dict.authPassword}</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={dict.authPassword}
              className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
            />
          </div>
        </div>
      )}

      <div className="space-y-1">
        <label className="block text-[11px] text-slate-400">{dict.oauth2Scope}</label>
        <input
          value={scope}
          onChange={(e) => setScope(e.target.value)}
          placeholder="read write"
          className="w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
        />
      </div>

      {errMsg && (
        <div className="px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 text-[11px] font-mono break-all">
          {errMsg}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
        <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={saveToEnv}
            onChange={(e) => setSaveToEnv(e.target.checked)}
            className="accent-indigo-500"
          />
          <span>{dict.oauth2SaveToEnv}</span>
        </label>
        <button
          type="button"
          disabled={!canFetch}
          onClick={() => void handleFetch()}
          className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
          <span>{busy ? dict.oauth2Fetching : dict.oauth2FetchToken}</span>
        </button>
      </div>

      <OAuth2RefreshBar
        dict={dict}
        tokenUrl={tokenUrl}
        clientId={clientId}
        clientSecret={clientSecret}
        scope={scope}
        initialRefreshToken={lastRefreshToken}
        expiresAtMs={lastExpiresAt}
        verifyTls={verifyTls}
        onApplyToken={onApplyToken}
        onNotify={onNotify}
      />
      <OAuth2SlotsPanel
        dict={dict}
        onApplyToken={(tok, slot) => {
          void onApplyToken(tok, saveToEnv);
          onNotify?.(`Switched OAuth2 slot: ${slot}`);
        }}
        onNotify={onNotify}
      />
    </div>
  );
}
