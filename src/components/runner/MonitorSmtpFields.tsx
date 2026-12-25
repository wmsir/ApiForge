import { ChevronDown, ChevronRight, Eye, EyeOff, Loader2, Mail, Send } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage } from "../../services/tauriBridge";
import { sendMonitorEmailAlert } from "../../services/v030Bridge";
import type { SmtpAlertConfig, SmtpTlsMode } from "../../types/v030";

const INPUT_CLS =
  "w-full px-2.5 py-1.5 text-xs font-mono rounded-md border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

function defaultPortForTls(mode: SmtpTlsMode): number {
  if (mode === "implicit") return 465;
  if (mode === "none") return 25;
  return 587;
}

export interface MonitorSmtpFieldsProps {
  dict: I18nDict;
  value: SmtpAlertConfig;
  onChange: (next: SmtpAlertConfig) => void;
  onNotify: (msg: string) => void;
}

export function MonitorSmtpFields({ dict, value, onChange, onNotify }: MonitorSmtpFieldsProps) {
  const [open, setOpen] = useState(value.enabled);
  const [showPass, setShowPass] = useState(false);
  const [sending, setSending] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleTlsModeChange = (mode: SmtpTlsMode) => {
    const isStandardPort = value.port === 587 || value.port === 465 || value.port === 25 || !value.port;
    onChange({ ...value, tlsMode: mode, port: isStandardPort ? defaultPortForTls(mode) : value.port });
  };

  const canSendTest =
    !sending &&
    value.host.trim().length > 0 &&
    value.from.trim().length > 0 &&
    value.to.trim().length > 0;

  const handleSendTest = async () => {
    if (!canSendTest) return;
    setSending(true);
    setErrMsg(null);
    try {
      const res = await sendMonitorEmailAlert({
        host: value.host.trim(),
        port: Math.min(65535, Math.max(1, value.port || defaultPortForTls(value.tlsMode))),
        tlsMode: value.tlsMode,
        verifyTls: value.verifyTls,
        username: value.username.trim() || undefined,
        password: value.password || undefined,
        from: value.from.trim(),
        to: value.to.trim(),
        subject: "[ApiForge] Monitor SMTP Test Alert",
        body: "This is a test notification from ApiForge Scheduled Monitors.",
      });
      if (!res.ok && res.error) {
        setErrMsg(res.error);
        onNotify(res.error);
      } else {
        onNotify(res.summary || tr(dict, "smtpTestSentToast", "Test email alert sent"));
      }
    } catch (err) {
      const msg = extractErrorMessage(err);
      setErrMsg(msg);
      onNotify(msg);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950/60 overflow-hidden text-xs">
      <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 font-medium text-slate-200 hover:text-indigo-300 cursor-pointer"
        >
          {open ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
          <Mail className="w-3.5 h-3.5 text-indigo-400" />
          <span>{tr(dict, "smtpAlertTitle", "SMTP Email Alerts")}</span>
        </button>
        <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={value.enabled}
            onChange={(e) => {
              const checked = e.target.checked;
              onChange({ ...value, enabled: checked });
              if (checked) setOpen(true);
            }}
            className="accent-indigo-500 cursor-pointer"
          />
          <span>{dict.enabled}</span>
        </label>
      </div>

      {open && (
        <div className="px-2.5 pb-2.5 pt-2 border-t border-slate-800 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <label className="sm:col-span-6 space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "smtpHost", "SMTP Host")}</span>
              <input value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value })} placeholder="smtp.example.com" className={INPUT_CLS} />
            </label>
            <label className="sm:col-span-2 space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "dbPortLabel", "Port")}</span>
              <input type="number" min={1} max={65535} value={value.port} onChange={(e) => onChange({ ...value, port: Number(e.target.value) || 0 })} className={INPUT_CLS} />
            </label>
            <label className="sm:col-span-4 space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "smtpTlsMode", "TLS Mode")}</span>
              <select value={value.tlsMode} onChange={(e) => handleTlsModeChange(e.target.value as SmtpTlsMode)} aria-label={tr(dict, "smtpTlsMode", "TLS Mode")} className={INPUT_CLS}>
                <option value="starttls" className="bg-slate-900">STARTTLS (587)</option>
                <option value="implicit" className="bg-slate-900">Implicit TLS (465)</option>
                <option value="none" className="bg-slate-900">None (25)</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="block text-[11px] text-slate-400">{dict.authUsername}</span>
              <input value={value.username} onChange={(e) => onChange({ ...value, username: e.target.value })} placeholder="alerts@example.com" className={INPUT_CLS} />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-slate-400">{dict.authPassword}</span>
              <div className="relative">
                <input
                  type={showPass ? "text" : "password"}
                  value={value.password}
                  onChange={(e) => onChange({ ...value, password: e.target.value })}
                  placeholder="••••••••"
                  className={`${INPUT_CLS} pr-8`}
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  aria-label={dict.revealSecret}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-indigo-400 cursor-pointer"
                >
                  {showPass ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "smtpFrom", "From Email")}</span>
              <input value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} placeholder="alerts@example.com" className={INPUT_CLS} />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-slate-400">{tr(dict, "smtpTo", "To Recipients (comma-separated)")}</span>
              <input value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} placeholder="ops@example.com, dev@example.com" className={INPUT_CLS} />
            </label>
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={value.verifyTls}
                disabled={value.tlsMode === "none"}
                onChange={(e) => onChange({ ...value, verifyTls: e.target.checked })}
                className="accent-indigo-500 disabled:opacity-40"
              />
              <span>{dict.reqVerifyTls}</span>
            </label>
            <button
              type="button"
              disabled={!canSendTest}
              onClick={() => void handleSendTest()}
              className="px-3 py-1.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>{tr(dict, "smtpSendTestBtn", "Send Test Email")}</span>
            </button>
          </div>

          {errMsg && (
            <div className="px-2.5 py-1.5 rounded border border-rose-500/40 bg-rose-950/60 text-rose-300 text-[11px] font-mono break-all">
              {errMsg}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
