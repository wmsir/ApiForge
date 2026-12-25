import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import type { AkamaiEdgeGridAuthConfig } from "../../types/v030";

const INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

export interface AkamaiEdgeGridFieldsProps {
  dict: I18nDict;
  auth: AkamaiEdgeGridAuthConfig;
  onChange: (next: AkamaiEdgeGridAuthConfig) => void;
}

export function AkamaiEdgeGridFields({ dict, auth, onChange }: AkamaiEdgeGridFieldsProps) {
  const [showSecret, setShowSecret] = useState(false);

  return (
    <div className="space-y-2 text-xs">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "authEdgeGridClientToken", "Client Token")}
          </span>
          <input
            value={auth.clientToken}
            onChange={(e) => onChange({ ...auth, clientToken: e.target.value })}
            placeholder="akab-... / {{akamaiClientToken}}"
            className={INPUT_CLS}
          />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "authEdgeGridAccessToken", "Access Token")}
          </span>
          <input
            value={auth.accessToken}
            onChange={(e) => onChange({ ...auth, accessToken: e.target.value })}
            placeholder="akab-... / {{akamaiAccessToken}}"
            className={INPUT_CLS}
          />
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "authEdgeGridClientSecret", "Client Secret")}
          </span>
          <div className="relative">
            <input
              type={showSecret ? "text" : "password"}
              value={auth.clientSecret}
              onChange={(e) => onChange({ ...auth, clientSecret: e.target.value })}
              placeholder="{{akamaiClientSecret}}"
              className={`${INPUT_CLS} pr-8`}
            />
            <button
              type="button"
              onClick={() => setShowSecret((v) => !v)}
              aria-label={dict.revealSecret}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-indigo-400 cursor-pointer"
            >
              {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-slate-400">
            {tr(dict, "authEdgeGridHeadersToSign", "Headers to Sign (optional)")}
          </span>
          <input
            value={auth.headersToSign}
            onChange={(e) => onChange({ ...auth, headersToSign: e.target.value })}
            placeholder="x-custom-id, x-tenant"
            className={INPUT_CLS}
          />
        </label>
      </div>

      <div className="text-[11px] text-slate-500">
        {tr(
          dict,
          "authEdgeGridHint",
          "Signs each request with an Akamai EdgeGrid EG1-HMAC-SHA256 Authorization header, timestamp, nonce, and content hash."
        )}
      </div>
    </div>
  );
}
