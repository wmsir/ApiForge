import {
  Check, Clock, Copy, Eye, EyeOff, KeyRound, Loader2, Plus, Radio, RefreshCw, Trash2, Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";
import { listenOAuth2CallbackOnce } from "../../services/v080Bridge";
import type { OAuth2CallbackResult, OAuth2TokenSlot } from "../../types/v080";

export interface OAuth2SlotsPanelProps {
  dict: I18nDict;
  activeToken?: string;
  onApplyToken: (accessToken: string, slotName: string) => void;
  onCapturedAuthCode?: (code: string, state: string, redirectUri: string) => void;
  onNotify?: (msg: string) => void;
}

const SLOTS_STORAGE_KEY = "apiforge.oauth2Slots.v1";
const QUICK_SLOTS = ["Admin", "User", "QA"] as const;
const tr = (dict: I18nDict, key: string, fb: string): string =>
  (dict as Record<string, string>)[key] || fb;
const INP =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

function isValidSlot(v: unknown): v is OAuth2TokenSlot {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.id === "string" && typeof r.name === "string" && typeof r.accessToken === "string" && typeof r.updatedAtMs === "number";
}

function loadSlots(): OAuth2TokenSlot[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(SLOTS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isValidSlot) : [];
  } catch {
    return [];
  }
}

function persistSlots(slots: OAuth2TokenSlot[]): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(SLOTS_STORAGE_KEY, JSON.stringify(slots));
  } catch {
    // ignore storage errors
  }
}

const makeStateNonce = (): string => `st_${Math.random().toString(36).slice(2, 10)}`;
const maskToken = (t: string): string => (t.length <= 10 ? "••••••••" : `${t.slice(0, 4)}••••${t.slice(-4)}`);

function formatExpiry(expiresAtMs: number | null | undefined, nowMs: number): { label: string; tone: string } {
  if (!expiresAtMs) return { label: "No expiry", tone: "bg-slate-800 text-slate-400 border-slate-700" };
  const diffSec = Math.floor((expiresAtMs - nowMs) / 1000);
  if (diffSec <= 0) return { label: "Expired", tone: "bg-rose-950/70 text-rose-300 border-rose-500/40" };
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const label = hrs > 0 ? `${hrs}h ${mins}m` : mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
  const tone = diffSec < 300 ? "bg-amber-950/70 text-amber-300 border-amber-500/40" : "bg-emerald-950/70 text-emerald-300 border-emerald-500/35";
  return { label, tone };
}

export function OAuth2SlotsPanel({
  dict, activeToken, onApplyToken, onCapturedAuthCode, onNotify,
}: OAuth2SlotsPanelProps) {
  const [slots, setSlots] = useState<OAuth2TokenSlot[]>(() => loadSlots());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [slotName, setSlotName] = useState("Admin");
  const [slotToken, setSlotToken] = useState("");
  const [slotTtlMin, setSlotTtlMin] = useState("60");
  const [slotScope, setSlotScope] = useState("");
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [port, setPort] = useState(18923);
  const [expectedState, setExpectedState] = useState(() => makeStateNonce());
  const [listening, setListening] = useState(false);
  const [callbackRes, setCallbackRes] = useState<OAuth2CallbackResult | null>(null);
  const [callbackErr, setCallbackErr] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"uri" | "code" | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  const safePort = Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : 18923;
  const redirectUri = `http://127.0.0.1:${safePort}/callback`;

  const handleSaveSlot = () => {
    const name = slotName.trim();
    const token = slotToken.trim();
    if (!name || !token) return;
    const ttl = Number(slotTtlMin);
    const expiresAtMs = Number.isFinite(ttl) && ttl > 0 ? Date.now() + ttl * 60_000 : null;
    const now = Date.now();
    const existing = slots.find((s) => s.name.toLowerCase() === name.toLowerCase());
    const nextSlot: OAuth2TokenSlot = {
      id: existing?.id ?? `slot-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name,
      accessToken: token,
      tokenType: "Bearer",
      scope: slotScope.trim() || undefined,
      expiresAtMs,
      updatedAtMs: now,
    };
    const next = existing ? slots.map((s) => (s.id === existing.id ? nextSlot : s)) : [nextSlot, ...slots];
    setSlots(next);
    persistSlots(next);
    setSlotToken("");
    onNotify?.(tr(dict, "oauth2SlotSaved", `Saved token slot "${name}"`));
  };

  const handleDeleteSlot = (id: string) => {
    const next = slots.filter((s) => s.id !== id);
    setSlots(next);
    persistSlots(next);
  };

  const handleCopy = async (kind: "uri" | "code", text: string) => {
    try {
      await copyTextToClipboard(text);
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey((prev) => (prev === kind ? null : prev)), 1400);
      onNotify?.(kind === "uri" ? tr(dict, "oauth2UriCopied", "Redirect URI copied") : tr(dict, "oauth2CodeCopied", "Auth code copied"));
    } catch (err) {
      onNotify?.(extractErrorMessage(err));
    }
  };

  const handleStartListener = async () => {
    if (listening) return;
    setListening(true);
    setCallbackErr(null);
    setCallbackRes(null);
    try {
      const res = await listenOAuth2CallbackOnce({ port: safePort, expectedState: expectedState.trim(), timeoutSecs: 120 });
      setCallbackRes(res);
      if (res.ok && res.code) {
        onCapturedAuthCode?.(res.code, res.state ?? expectedState.trim(), res.redirectUri || redirectUri);
        onNotify?.(tr(dict, "oauth2CodeCaptured", "Authorization code captured from loopback callback"));
      } else {
        const msg = res.errorDescription || res.error || tr(dict, "oauth2CallbackFailed", "OAuth2 callback did not return a code");
        setCallbackErr(msg);
        onNotify?.(msg);
      }
    } catch (err) {
      const msg = extractErrorMessage(err);
      setCallbackErr(msg);
      onNotify?.(msg);
    } finally {
      setListening(false);
    }
  };

  return (
    <div className="space-y-3 text-xs">
      <section className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 font-semibold text-slate-200">
            <Users className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "oauth2SlotsTitle", "Multi-Account Token Slots")}</span>
            <span className="px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">{slots.length}</span>
          </div>
          <div className="flex items-center gap-1">
            {QUICK_SLOTS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setSlotName(preset)}
                className={`px-2 py-0.5 rounded border text-[10px] cursor-pointer ${slotName === preset ? "border-indigo-500 bg-indigo-950 text-indigo-200" : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"}`}
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <label className="sm:col-span-3 space-y-1">
            <span className="block text-[10px] text-slate-400">{tr(dict, "oauth2SlotName", "Slot Name")}</span>
            <input value={slotName} onChange={(e) => setSlotName(e.target.value)} placeholder="Admin" className={INP} />
          </label>
          <label className="sm:col-span-5 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[10px] text-slate-400">{tr(dict, "oauth2SlotToken", "Access Token")}</span>
              {activeToken && (
                <button type="button" onClick={() => setSlotToken(activeToken)} className="text-[10px] text-indigo-400 hover:text-indigo-300 cursor-pointer">
                  {tr(dict, "oauth2FillActive", "Use Active")}
                </button>
              )}
            </div>
            <input type="password" value={slotToken} onChange={(e) => setSlotToken(e.target.value)} placeholder="eyJhbGci..." className={INP} />
          </label>
          <label className="sm:col-span-2 space-y-1">
            <span className="block text-[10px] text-slate-400">{tr(dict, "oauth2SlotTtl", "TTL (min)")}</span>
            <input type="number" min={0} value={slotTtlMin} onChange={(e) => setSlotTtlMin(e.target.value)} placeholder="60" className={INP} />
          </label>
          <div className="sm:col-span-2">
            <button type="button" disabled={!slotName.trim() || !slotToken.trim()} onClick={handleSaveSlot} className="w-full px-2.5 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center justify-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /><span>{tr(dict, "save", "Save")}</span>
            </button>
          </div>
        </div>

        <input value={slotScope} onChange={(e) => setSlotScope(e.target.value)} placeholder={tr(dict, "oauth2SlotScopePh", "Optional scope note (e.g. read:orders write:admin)")} aria-label={tr(dict, "oauth2SlotScopePh", "Optional scope note")} className={INP} />

        {slots.length === 0 ? (
          <div className="text-[11px] text-slate-500 text-center py-3">
            {tr(dict, "oauth2SlotsEmpty", "No token slots saved yet. Store Admin, User, or QA tokens for 1-click switching.")}
          </div>
        ) : (
          <div className="space-y-1.5 max-h-44 overflow-y-auto">
            {slots.map((slot) => {
              const isActive = Boolean(activeToken && slot.accessToken === activeToken);
              const exp = formatExpiry(slot.expiresAtMs, nowMs);
              const isShown = Boolean(revealed[slot.id]);
              return (
                <div key={slot.id} className={`px-2.5 py-2 rounded-lg border flex items-center justify-between gap-2 flex-wrap ${isActive ? "border-emerald-500/50 bg-emerald-950/25" : "border-slate-800 bg-slate-900/70"}`}>
                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                    <span className="font-semibold text-slate-100">{slot.name}</span>
                    {isActive && <span className="px-1.5 py-0.2 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/35 text-[10px]">{tr(dict, "oauth2SlotActive", "Active")}</span>}
                    <span className="font-mono text-[11px] text-slate-400 truncate max-w-[160px]">{isShown ? slot.accessToken : maskToken(slot.accessToken)}</span>
                    <button type="button" onClick={() => setRevealed((p) => ({ ...p, [slot.id]: !isShown }))} aria-label={dict.revealSecret} className="text-slate-500 hover:text-indigo-400 cursor-pointer">
                      {isShown ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    </button>
                    <span className={`px-1.5 py-0.5 rounded border font-mono text-[10px] inline-flex items-center gap-1 ${exp.tone}`}>
                      <Clock className="w-2.5 h-2.5" /><span>{exp.label}</span>
                    </span>
                    {slot.scope && <span className="text-[10px] font-mono text-slate-500">{slot.scope}</span>}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        onApplyToken(slot.accessToken, slot.name);
                        onNotify?.(tr(dict, "oauth2SlotApplied", `Switched to "${slot.name}" token`));
                      }}
                      className="px-2.5 py-1 rounded bg-indigo-500 hover:bg-indigo-600 text-white font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /><span>{tr(dict, "oauth2UseToken", "Use Token")}</span>
                    </button>
                    <button type="button" onClick={() => handleDeleteSlot(slot.id)} aria-label={tr(dict, "delete", "Delete")} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 font-semibold text-slate-200">
            <Radio className={`w-3.5 h-3.5 ${listening ? "text-emerald-400 animate-pulse" : "text-indigo-400"}`} />
            <span>{tr(dict, "oauth2LoopbackTitle", "Loopback Redirect Catcher")}</span>
          </div>
          <button type="button" disabled={listening} onClick={() => void handleStartListener()} className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer">
            {listening ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}
            <span>{listening ? tr(dict, "oauth2ListeningBtn", "Waiting for Callback...") : tr(dict, "oauth2StartListenerBtn", "Start Callback Listener")}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <label className="sm:col-span-3 space-y-1">
            <span className="block text-[10px] text-slate-400">{tr(dict, "oauth2CallbackPort", "Loopback Port")}</span>
            <input type="number" min={1024} max={65535} disabled={listening} value={port} onChange={(e) => setPort(Number(e.target.value) || 18923)} className={INP} />
          </label>
          <div className="sm:col-span-4 space-y-1">
            <span className="block text-[10px] text-slate-400">{tr(dict, "oauth2CallbackState", "Expected State")}</span>
            <div className="flex items-center gap-1">
              <input disabled={listening} value={expectedState} onChange={(e) => setExpectedState(e.target.value)} className={INP} />
              <button type="button" disabled={listening} onClick={() => setExpectedState(makeStateNonce())} title={tr(dict, "oauth2RegenState", "Generate new state")} className="p-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-400 hover:text-indigo-300 cursor-pointer">
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="sm:col-span-5 space-y-1">
            <span className="block text-[10px] text-slate-400">{tr(dict, "oauth2RedirectUriLabel", "Redirect URI")}</span>
            <div className="flex items-center gap-1">
              <input readOnly value={redirectUri} className={`${INP} text-indigo-300`} />
              <button type="button" onClick={() => void handleCopy("uri", redirectUri)} title={tr(dict, "copy", "Copy")} className="p-1.5 rounded-md border border-slate-700 bg-slate-900 text-slate-300 hover:border-indigo-500 cursor-pointer shrink-0">
                {copiedKey === "uri" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>

        {callbackErr && (
          <div className="px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 text-[11px] font-mono break-all">{callbackErr}</div>
        )}

        {callbackRes?.ok && callbackRes.code && (
          <div className="px-2.5 py-2 rounded-lg border border-emerald-500/40 bg-emerald-950/40 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-emerald-300">{tr(dict, "oauth2CapturedCodeTitle", "Captured Authorization Code")}</span>
              <button type="button" onClick={() => void handleCopy("code", callbackRes.code ?? "")} className="px-2 py-0.5 rounded border border-emerald-500/40 bg-slate-950 text-emerald-300 hover:bg-emerald-500 hover:text-white inline-flex items-center gap-1 text-[10px] cursor-pointer">
                {copiedKey === "code" ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}<span>{tr(dict, "copy", "Copy")}</span>
              </button>
            </div>
            <div className="font-mono text-[11px] text-slate-100 break-all">{callbackRes.code}</div>
            {callbackRes.state && <div className="font-mono text-[10px] text-slate-400">state: {callbackRes.state}</div>}
          </div>
        )}
      </section>
    </div>
  );
}
