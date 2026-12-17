import { Crown, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import type { I18nDict } from "../../i18n";
import { activateLicense, deactivateLicense, extractErrorMessage } from "../../services/tauriBridge";
import type { LicenseStatus } from "../../types/api";

interface LicenseModalProps {
  dict: I18nDict;
  license: LicenseStatus;
  onChange: (next: LicenseStatus) => void;
  onClose: () => void;
}

export function LicenseModal({ dict, license, onChange, onClose }: LicenseModalProps) {
  const [keyInput, setKeyInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handleActivate = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await activateLicense(keyInput);
      onChange(next);
      setKeyInput("");
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeactivate = async () => {
    setBusy(true);
    setError(null);
    try {
      onChange(await deactivateLicense());
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const isPro = license.state === "active";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--af-backdrop)" }}
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            {isPro ? (
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            ) : (
              <Crown className="w-4 h-4 text-amber-400" />
            )}
            <h3 className="text-sm font-semibold text-slate-100">{dict.licenseTitle}</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-slate-400 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <div className="p-3 rounded-lg border border-slate-800 bg-slate-950 space-y-1 text-xs">
            <div className="font-semibold text-slate-100">
              {license.state === "active"
                ? dict.licenseActive
                : license.state === "expired"
                  ? dict.licenseExpired
                  : dict.licenseFree}
            </div>
            {license.licenseId && (
              <div className="font-mono text-[11px] text-slate-400">
                ID: {license.licenseId} · Edition: {license.edition?.toUpperCase()} · Seats:{" "}
                {license.seats} · Expires: {license.expiresAt ?? "Perpetual"}
              </div>
            )}
            {license.devKeyBuild && (
              <div className="text-[11px] text-amber-400">
                DEV key build (accepts keys from `node scripts/license-tool.mjs issue --dev`)
              </div>
            )}
          </div>

          <textarea
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            rows={3}
            placeholder={dict.licensePlaceholder}
            className="w-full p-2.5 text-xs font-mono rounded-lg border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
          />

          {error && (
            <div className="p-2 rounded border border-rose-500/40 bg-rose-950 text-rose-300 text-xs font-mono">
              {error}
            </div>
          )}

          <div className="flex justify-between items-center pt-1">
            {isPro ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleDeactivate}
                className="px-3 py-1.5 text-xs rounded-md border border-rose-500/40 text-rose-400 hover:bg-rose-950 cursor-pointer"
              >
                {dict.deactivate}
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-xs rounded-md border border-slate-700 text-slate-300 cursor-pointer"
              >
                {dict.close}
              </button>
              <button
                type="button"
                disabled={busy || !keyInput.trim()}
                onClick={handleActivate}
                className="px-3.5 py-1.5 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold disabled:opacity-40 cursor-pointer"
              >
                {dict.activate}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
