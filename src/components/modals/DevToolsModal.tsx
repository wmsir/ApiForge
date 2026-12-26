import { Check, Clock, Code2, Copy, Database, Download, Hash, KeyRound, Network, Radio, Regex, Wrench, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { fmt, type I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage, saveTextWithDialog } from "../../services/tauriBridge";
import {
  decodeBase64Utf8,
  decodeJwt,
  decodeUrlSafe,
  encodeBase64Utf8,
  encodeUrlSafe,
  parseTimestampInput,
} from "../../utils/devTools";
import { generateTypesFromJson, TYPE_GEN_TARGETS, type TypeGenTarget } from "../../utils/typeGenerator";
import { DevToolsCryptoTab } from "./DevToolsCryptoTab";
import { DevToolsDbTab } from "./DevToolsDbTab";
import { DevToolsMqttTab } from "./DevToolsMqttTab";
import { DevToolsRegexDiffTab } from "./DevToolsRegexDiffTab";
import { ExtraProtocolsV050Panel } from "./ExtraProtocolsV050Panel";

export type DevToolsTab = "jwt" | "types" | "codec" | "crypto" | "regex_diff" | "db" | "mqtt" | "protocols_v050";

interface DevToolsModalProps {
  dict: I18nDict;
  initialTab?: DevToolsTab;
  initialJwt?: string;
  initialJson?: string;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function DevToolsModal({
  dict,
  initialTab = "jwt",
  initialJwt = "",
  initialJson = "",
  onNotify,
  onClose,
}: DevToolsModalProps) {
  const titleId = useId();
  const [tab, setTab] = useState<DevToolsTab>(initialTab);
  const [jwtInput, setJwtInput] = useState(initialJwt);
  const [jsonInput, setJsonInput] = useState(initialJson);
  const [typeTarget, setTypeTarget] = useState<TypeGenTarget>("typescript");
  const [rootName, setRootName] = useState("ApiResponse");
  const [codecInput, setCodecInput] = useState("");
  const [codecOutput, setCodecOutput] = useState("");
  const [tsInput, setTsInput] = useState(() => String(Math.floor(Date.now() / 1000)));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const decodedJwt = useMemo(() => (jwtInput.trim() ? decodeJwt(jwtInput) : null), [jwtInput]);
  const typeResult = useMemo(
    () => (jsonInput.trim() ? generateTypesFromJson(jsonInput, typeTarget, rootName || "ApiResponse") : null),
    [jsonInput, typeTarget, rootName]
  );
  const parsedTs = useMemo(() => parseTimestampInput(tsInput), [tsInput]);

  const copyValue = async (key: string, text: string) => {
    if (!text) return;
    try {
      await copyTextToClipboard(text);
      setCopiedKey(key);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedKey(null), 1500);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleSaveTypes = async () => {
    if (!typeResult || !typeResult.ok) return;
    const ext = TYPE_GEN_TARGETS.find((t) => t.id === typeTarget)?.ext ?? "txt";
    try {
      const saved = await saveTextWithDialog(`${(rootName || "api-response").toLowerCase()}.${ext}`, typeResult.code);
      if (saved) onNotify(fmt(dict.toastSavedFile, { file: saved }));
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const runCodec = (fn: (v: string) => string) => {
    try {
      setCodecOutput(fn(codecInput));
    } catch (err) {
      setCodecOutput(extractErrorMessage(err));
    }
  };

  const jwtBadge = (status: "valid" | "expired" | "not_yet_valid" | "no_exp") => {
    if (status === "valid") return { cls: "bg-emerald-950 text-emerald-400 border-emerald-500/40", label: dict.jwtStatusValid };
    if (status === "expired") return { cls: "bg-rose-950 text-rose-400 border-rose-500/40", label: dict.jwtStatusExpired };
    if (status === "not_yet_valid") return { cls: "bg-amber-950 text-amber-400 border-amber-500/40", label: dict.jwtStatusNotYet };
    return { cls: "bg-slate-800 text-slate-300 border-slate-700", label: dict.jwtStatusNoExp };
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
        className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[86vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-indigo-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">
              {dict.devToolsTitle}
            </h3>
          </div>
          <button type="button" onClick={onClose} aria-label={dict.close} className="p-1 text-slate-400 hover:text-slate-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 pt-2.5 pb-2 border-b border-slate-800 flex items-center gap-1.5 flex-wrap">
          {([
            { id: "jwt", label: dict.devToolsJwtTab, icon: KeyRound },
            { id: "types", label: dict.devToolsTypesTab, icon: Code2 },
            { id: "codec", label: dict.devToolsCodecTab, icon: Clock },
            { id: "crypto", label: dict.devToolsCryptoTab, icon: Hash },
            { id: "regex_diff", label: dict.devToolsRegexDiffTab, icon: Regex },
            { id: "db", label: dict.devToolsDbTab, icon: Database },
            { id: "mqtt", label: (dict as Record<string, string>).devToolsMqttTab || "MQTT", icon: Radio },
            { id: "protocols_v050", label: (dict as Record<string, string>).devToolsExtraProtocolsTab || "AMQP / STOMP / SSH", icon: Network },
          ] as const).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer ${
                  tab === t.id
                    ? "bg-indigo-500 text-white border-indigo-500"
                    : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {tab === "jwt" && (
            <div className="space-y-3">
              <textarea
                value={jwtInput}
                onChange={(e) => setJwtInput(e.target.value)}
                rows={3}
                placeholder={dict.jwtInputPlaceholder}
                className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
              />
              {jwtInput.trim() && !decodedJwt && (
                <div className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 text-xs">{dict.jwtInvalid}</div>
              )}
              {decodedJwt && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 flex-wrap text-[11px] font-mono">
                    <span className={`px-2 py-0.5 rounded border font-semibold ${jwtBadge(decodedJwt.status).cls}`}>
                      {jwtBadge(decodedJwt.status).label}
                    </span>
                    {decodedJwt.issuedAt && <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">iat: {decodedJwt.issuedAt}</span>}
                    {decodedJwt.expiresAt && <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">exp: {decodedJwt.expiresAt}</span>}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {([
                      { key: "hdr", title: dict.jwtHeader, data: decodedJwt.header },
                      { key: "pay", title: dict.jwtPayload, data: decodedJwt.payload },
                    ] as const).map((sec) => {
                      const jsonStr = JSON.stringify(sec.data, null, 2);
                      return (
                        <div key={sec.key} className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
                          <div className="px-3 py-1.5 border-b border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
                            <span className="font-semibold">{sec.title}</span>
                            <button type="button" onClick={() => void copyValue(sec.key, jsonStr)} className="text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer">
                              {copiedKey === sec.key ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                              <span>{copiedKey === sec.key ? dict.copied : dict.copyCode}</span>
                            </button>
                          </div>
                          <pre className="p-3 text-xs font-mono text-slate-200 overflow-auto max-h-64 whitespace-pre-wrap break-all">{jsonStr}</pre>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "types" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {TYPE_GEN_TARGETS.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setTypeTarget(t.id)}
                      className={`px-2.5 py-1 rounded text-xs border cursor-pointer ${
                        typeTarget === t.id ? "bg-indigo-500 text-white border-indigo-500" : "bg-slate-950 text-slate-300 border-slate-700"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="text-[11px] text-slate-400">{dict.typeGenRootName}</label>
                  <input
                    value={rootName}
                    onChange={(e) => setRootName(e.target.value)}
                    className="w-32 px-2 py-1 text-xs font-mono rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                  />
                  {typeResult?.ok && (
                    <>
                      <button type="button" onClick={() => void copyValue("types", typeResult.code)} className="px-2.5 py-1 text-xs rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer">
                        {copiedKey === "types" ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedKey === "types" ? dict.copied : dict.copyCode}</span>
                      </button>
                      <button type="button" onClick={() => void handleSaveTypes()} className="px-2.5 py-1 text-xs rounded bg-indigo-500 hover:bg-indigo-600 text-white inline-flex items-center gap-1 cursor-pointer">
                        <Download className="w-3 h-3" />
                        <span>{dict.exportSaveFile}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <textarea
                  value={jsonInput}
                  onChange={(e) => setJsonInput(e.target.value)}
                  rows={14}
                  placeholder={dict.typeGenPlaceholder}
                  className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <pre className="p-2.5 text-xs font-mono rounded-lg border border-slate-800 bg-slate-950 text-slate-200 overflow-auto max-h-80 whitespace-pre-wrap break-all">
                  {typeResult ? (typeResult.ok ? typeResult.code : typeResult.error) : dict.emptyValue}
                </pre>
              </div>
            </div>
          )}

          {tab === "codec" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-slate-200">{dict.codecBase64} / {dict.codecUrl}</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button type="button" onClick={() => runCodec(encodeBase64Utf8)} className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 cursor-pointer">Base64 {dict.codecEncode}</button>
                    <button type="button" onClick={() => runCodec(decodeBase64Utf8)} className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 cursor-pointer">Base64 {dict.codecDecode}</button>
                    <button type="button" onClick={() => runCodec(encodeUrlSafe)} className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 cursor-pointer">URL {dict.codecEncode}</button>
                    <button type="button" onClick={() => runCodec(decodeUrlSafe)} className="px-2 py-1 text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-200 hover:border-indigo-500 cursor-pointer">URL {dict.codecDecode}</button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <textarea value={codecInput} onChange={(e) => setCodecInput(e.target.value)} rows={4} className="p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
                  <textarea value={codecOutput} readOnly rows={4} className="p-2.5 text-xs font-mono rounded-lg border border-slate-800 bg-slate-950 text-emerald-300 outline-none" />
                </div>
              </div>

              <div className="pt-3 border-t border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-200">{dict.codecTimestamp}</span>
                  <button type="button" onClick={() => setTsInput(String(Math.floor(Date.now() / 1000)))} className="px-2.5 py-1 text-[11px] rounded border border-indigo-500/40 bg-indigo-950 text-indigo-300 cursor-pointer">{dict.codecNow}</button>
                </div>
                <input value={tsInput} onChange={(e) => setTsInput(e.target.value)} className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500" />
                {parsedTs && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono">
                    <div className="p-2 rounded border border-slate-800 bg-slate-950 text-slate-300">Unix (s): <span className="text-indigo-400">{parsedTs.unixSec}</span></div>
                    <div className="p-2 rounded border border-slate-800 bg-slate-950 text-slate-300">Unix (ms): <span className="text-indigo-400">{parsedTs.unixMs}</span></div>
                    <div className="p-2 rounded border border-slate-800 bg-slate-950 text-slate-300">ISO-8601: <span className="text-emerald-400">{parsedTs.isoUtc}</span></div>
                    <div className="p-2 rounded border border-slate-800 bg-slate-950 text-slate-300">Local: <span className="text-emerald-400">{parsedTs.localText}</span></div>
                  </div>
                )}
              </div>
            </div>
          )}
          {tab === "crypto" && <DevToolsCryptoTab dict={dict} onNotify={onNotify} />}
          {tab === "regex_diff" && <DevToolsRegexDiffTab dict={dict} />}
          {tab === "db" && <DevToolsDbTab dict={dict} onNotify={onNotify} />}
          {tab === "mqtt" && <DevToolsMqttTab dict={dict} onNotify={onNotify} />}
          {tab === "protocols_v050" && <ExtraProtocolsV050Panel dict={dict} />}
        </div>
      </div>
    </div>
  );
}
