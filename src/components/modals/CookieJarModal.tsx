import { Cookie, Eye, EyeOff, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { I18nDict } from "../../i18n";
import {
  clearCookies,
  deleteCookie,
  extractErrorMessage,
  listCookies,
  upsertCookie,
} from "../../services/tauriBridge";
import type { StoredCookie } from "../../types/api";
import { SECRET_MASK } from "../../utils/interpolation";
import { BrowserCookieImportCard } from "./BrowserCookieImportCard";
import { ConfirmModal } from "./ConfirmModal";

interface CookieJarModalProps {
  dict: I18nDict;
  onCookiesChanged: (count: number) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}

export function CookieJarModal({
  dict,
  onCookiesChanged,
  onNotify,
  onClose,
}: CookieJarModalProps) {
  const titleId = useId();
  const [cookies, setCookies] = useState<StoredCookie[]>([]);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [domain, setDomain] = useState("127.0.0.1");
  const [path, setPath] = useState("/");
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [secure, setSecure] = useState(false);
  const [httpOnly, setHttpOnly] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  useEffect(() => {
    let active = true;
    void listCookies()
      .then((list) => {
        if (!active) return;
        setCookies(list);
        onCookiesChanged(list.length);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
    return () => {
      active = false;
    };
  }, [onCookiesChanged, onNotify]);

  const handleAdd = async () => {
    const trimmedDomain = domain.trim();
    const trimmedName = name.trim();
    if (!trimmedDomain || !trimmedName) return;
    try {
      const next = await upsertCookie({
        id: `ck-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        domain: trimmedDomain,
        path: path.trim() || "/",
        name: trimmedName,
        value,
        expiresAtMs: null,
        secure,
        httpOnly,
        sameSite: "Lax",
      });
      setCookies(next);
      onCookiesChanged(next.length);
      setName("");
      setValue("");
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      const next = await deleteCookie(id);
      setCookies(next);
      onCookiesChanged(next.length);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleClearAll = async () => {
    try {
      const next = await clearCookies();
      setCookies(next);
      onCookiesChanged(next.length);
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  return (
    <>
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
        className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[84vh]"
      >
        <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cookie className="w-4 h-4 text-amber-400" />
            <h3 id={titleId} className="text-sm font-semibold text-slate-100">
              {dict.cookieJarTitle}
            </h3>
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
              {cookies.length}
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

        <div className="px-4 pt-3 space-y-3">
          <div className="flex items-center gap-2 text-[11px] text-amber-300 bg-amber-950/50 border border-amber-500/30 rounded-lg px-3 py-2">
            <ShieldAlert className="w-4 h-4 shrink-0 text-amber-400" />
            <span>{dict.cookieSecurityHint}</span>
          </div>

          <div className="p-3 rounded-lg border border-slate-800 bg-slate-950/70 space-y-2">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <input
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder={dict.cookieDomain}
                aria-label={dict.cookieDomain}
                className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
              />
              <input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={dict.cookiePath}
                aria-label={dict.cookiePath}
                className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
              />
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={dict.cookieName}
                aria-label={dict.cookieName}
                className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
              />
              <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void handleAdd()}
                placeholder={dict.cookieValue}
                aria-label={dict.cookieValue}
                className="px-2.5 py-1.5 text-xs font-mono rounded border border-slate-700 bg-slate-900 text-slate-100 outline-none focus:border-indigo-500"
              />
            </div>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-4 text-xs text-slate-300">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={secure}
                    onChange={(e) => setSecure(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>{dict.cookieSecure}</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={httpOnly}
                    onChange={(e) => setHttpOnly(e.target.checked)}
                    className="accent-indigo-500"
                  />
                  <span>{dict.cookieHttpOnly}</span>
                </label>
              </div>
              <button
                type="button"
                disabled={!domain.trim() || !name.trim()}
                onClick={() => void handleAdd()}
                className="px-3 py-1 text-xs rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{dict.cookieAdd}</span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {cookies.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-8">{dict.cookieJarEmpty}</div>
          ) : (
            <table className="w-full text-xs font-mono border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-sans text-slate-400">
                  <th className="py-1.5 pr-2 text-start font-medium">{dict.cookieDomain}</th>
                  <th className="py-1.5 pr-2 text-start font-medium">{dict.cookiePath}</th>
                  <th className="py-1.5 pr-2 text-start font-medium">{dict.cookieName}</th>
                  <th className="py-1.5 pr-2 text-start font-medium">{dict.cookieValue}</th>
                  <th className="py-1.5 pr-2 text-start font-medium">Flags</th>
                  <th className="py-1.5 text-end font-medium" />
                </tr>
              </thead>
              <tbody>
                {cookies.map((ck) => {
                  const isVisible = Boolean(revealed[ck.id]);
                  return (
                    <tr key={ck.id} className="border-b border-slate-800/70">
                      <td className="py-1.5 pr-2 text-slate-200 whitespace-nowrap">{ck.domain}</td>
                      <td className="py-1.5 pr-2 text-slate-400 whitespace-nowrap">{ck.path}</td>
                      <td className="py-1.5 pr-2 text-indigo-400 font-medium whitespace-nowrap">
                        {ck.name}
                      </td>
                      <td className="py-1.5 pr-2 text-slate-200 max-w-52">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate">
                            {isVisible ? ck.value : SECRET_MASK}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealed((prev) => ({ ...prev, [ck.id]: !isVisible }))
                            }
                            aria-label={dict.revealSecret}
                            className="p-0.5 text-slate-400 hover:text-indigo-400 cursor-pointer shrink-0"
                          >
                            {isVisible ? (
                              <EyeOff className="w-3.5 h-3.5" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-1.5 pr-2 text-[10px] font-sans space-x-1 whitespace-nowrap">
                        {ck.secure && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">
                            {dict.cookieSecure}
                          </span>
                        )}
                        {ck.httpOnly && (
                          <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-500/30">
                            {dict.cookieHttpOnly}
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 text-end">
                        <button
                          type="button"
                          onClick={() => void handleDelete(ck.id)}
                          aria-label={dict.removeRow}
                          className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="px-4 py-2 border-b border-slate-800 bg-slate-950/40">
          <BrowserCookieImportCard
            dict={dict}
            onImportedCookies={(imported) => {
              void listCookies().then((list) => {
                const merged = list.length >= imported.length ? list : [...imported, ...list];
                setCookies(merged);
                onCookiesChanged(merged.length);
              }).catch(() => undefined);
            }}
            onNotify={onNotify}
          />
        </div>

        <div className="px-4 py-3 border-t border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={cookies.length === 0}
            onClick={() => setConfirmClearAll(true)}
            className="px-3 py-1.5 text-xs rounded-md border border-rose-500/40 bg-rose-950/50 text-rose-300 hover:bg-rose-950 disabled:opacity-40 cursor-pointer"
          >
            {dict.cookieClearAll}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs rounded-md border border-slate-700 text-slate-200 hover:border-indigo-500/60 cursor-pointer"
          >
            {dict.close}
          </button>
        </div>
      </div>
    </div>
    {confirmClearAll && (
      <ConfirmModal
        dict={dict}
        title={dict.cookieClearAll}
        message={dict.confirmClearCookies}
        confirmLabel={dict.cookieClearAll}
        onConfirm={() => {
          setConfirmClearAll(false);
          void handleClearAll();
        }}
        onCancel={() => setConfirmClearAll(false)}
      />
    )}
    </>
  );
}
