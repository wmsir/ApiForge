import { FolderOpen, Loader2, Plus, Save, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { I18nDict } from "../../i18n";
import { extractErrorMessage, pickLocalFile } from "../../services/tauriBridge";
import { listClientCerts, saveClientCerts } from "../../services/v028Bridge";
import type { ClientCertConfig } from "../../types/v028";

export interface ClientCertsSectionProps {
  dict: I18nDict;
  onNotify: (msg: string) => void;
}

function tr(dict: I18nDict, key: string, fallback: string): string {
  const val = (dict as Record<string, string>)[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

function createEmptyCert(index: number): ClientCertConfig {
  return {
    id: `cert-${Date.now().toString(36)}-${index}`,
    label: `Client Cert #${index}`,
    hostPattern: "",
    certPemPath: "",
    keyPemPath: "",
    caPemPath: "",
    p12Path: "",
    p12Passphrase: "",
    enabled: true,
  };
}

export function ClientCertsSection({ dict, onNotify }: ClientCertsSectionProps) {
  const [certs, setCerts] = useState<ClientCertConfig[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void listClientCerts()
      .then((list) => {
        if (!active) return;
        setCerts(list);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractErrorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const updateCert = (id: string, patch: Partial<ClientCertConfig>) => {
    setCerts((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    setDirty(true);
    setError(null);
  };

  const handleAdd = () => {
    setCerts((prev) => [...prev, createEmptyCert(prev.length + 1)]);
    setDirty(true);
    setError(null);
  };

  const handleDelete = (id: string) => {
    setCerts((prev) => prev.filter((c) => c.id !== id));
    setDirty(true);
  };

  const handleBrowse = async (
    id: string,
    field: "certPemPath" | "keyPemPath" | "caPemPath" | "p12Path"
  ) => {
    try {
      const picked = await pickLocalFile();
      if (picked) updateCert(id, { [field]: picked });
    } catch (err) {
      onNotify(extractErrorMessage(err));
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await saveClientCerts(certs);
      setCerts(saved);
      setDirty(false);
      onNotify(tr(dict, "clientCertSaved", "Client certificates saved"));
    } catch (err) {
      const msg = extractErrorMessage(err);
      setError(msg);
      onNotify(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-3 rounded-xl border border-slate-800 bg-slate-950/60 space-y-3 text-xs">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <ShieldCheck className="w-4 h-4 text-indigo-400" />
            <span>{tr(dict, "clientCertTitle", "Client Certificates (mTLS) & Custom CA")}</span>
          </div>
          <p className="text-[11px] text-slate-400">
            {tr(
              dict,
              "clientCertHint",
              "Attach per-host PEM client certificates and custom CA bundles for mutual TLS requests."
            )}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleAdd}
            className="h-7 px-2.5 rounded-md border border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" />
            <span>{tr(dict, "clientCertAdd", "Add Cert")}</span>
          </button>
          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            className="h-7 px-2.5 rounded-md bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>
              {tr(dict, "clientCertSave", "Save Certificates")}
              {dirty ? " *" : ""}
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="p-2 rounded-lg border border-rose-500/40 bg-rose-950 text-rose-300 font-mono text-[11px] break-all"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="py-4 text-center text-slate-500">{dict.loading}</div>
      ) : certs.length === 0 ? (
        <div className="p-4 text-center text-slate-500 border border-dashed border-slate-800 rounded-lg text-[11px]">
          {tr(
            dict,
            "clientCertEmpty",
            "No client certificates configured. Click Add Cert to configure mTLS for a host."
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {certs.map((cert) => (
            <div
              key={cert.id}
              className="p-2.5 rounded-lg border border-slate-800 bg-slate-900/70 space-y-2"
            >
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="checkbox"
                  checked={cert.enabled}
                  aria-label={cert.label || cert.hostPattern || tr(dict, "clientCertLabel", "Label")}
                  onChange={(e) => updateCert(cert.id, { enabled: e.target.checked })}
                  className="accent-indigo-500 cursor-pointer"
                />
                <input
                  value={cert.label}
                  onChange={(e) => updateCert(cert.id, { label: e.target.value })}
                  placeholder={tr(dict, "clientCertLabel", "Label")}
                  aria-label={tr(dict, "clientCertLabel", "Label")}
                  className="w-36 px-2 py-1 rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                />
                <input
                  value={cert.hostPattern}
                  onChange={(e) => updateCert(cert.id, { hostPattern: e.target.value })}
                  placeholder="*.corp.internal"
                  aria-label={tr(dict, "clientCertHostPattern", "Host Pattern")}
                  className="flex-1 min-w-36 px-2 py-1 font-mono rounded border border-slate-700 bg-slate-950 text-indigo-300 outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  aria-label={tr(dict, "clientCertDelete", "Remove certificate")}
                  onClick={() => handleDelete(cert.id)}
                  className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {(
                [
                  {
                    field: "certPemPath" as const,
                    label: tr(dict, "clientCertPemPath", "Client Cert (.pem)"),
                    placeholder: "/path/to/client.pem",
                  },
                  {
                    field: "keyPemPath" as const,
                    label: tr(dict, "clientCertKeyPath", "Private Key (.pem)"),
                    placeholder: "/path/to/client-key.pem",
                  },
                  {
                    field: "caPemPath" as const,
                    label: tr(dict, "clientCertCaPath", "Custom CA (.pem, optional)"),
                    placeholder: "/path/to/custom-ca.pem",
                  },
                  {
                    field: "p12Path" as const,
                    label: tr(dict, "clientCertP12Path", "PKCS#12 (.p12/.pfx)"),
                    placeholder: "/path/to/client.p12 (optional, overrides PEM)",
                  },
                ] as const
              ).map((row) => (
                <div key={row.field} className="flex items-center gap-1.5">
                  <span className="w-32 shrink-0 text-[11px] text-slate-400 truncate">
                    {row.label}
                  </span>
                  <input
                    value={cert[row.field] ?? ""}
                    onChange={(e) => updateCert(cert.id, { [row.field]: e.target.value })}
                    placeholder={row.placeholder}
                    aria-label={row.label}
                    className="flex-1 min-w-0 px-2 py-1 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                  />
                  <button
                    type="button"
                    aria-label={`${tr(dict, "clientCertBrowse", "Browse file")}: ${row.label}`}
                    onClick={() => void handleBrowse(cert.id, row.field)}
                    className="p-1 rounded border border-slate-700 bg-slate-950 text-slate-400 hover:text-indigo-400 hover:border-indigo-500/60 cursor-pointer shrink-0"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              {(cert.p12Path ?? "").trim().length > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="w-32 shrink-0 text-[11px] text-slate-400 truncate">
                    {tr(dict, "clientCertP12Pass", "PKCS#12 Passphrase")}
                  </span>
                  <input
                    type="password"
                    value={cert.p12Passphrase ?? ""}
                    onChange={(e) => updateCert(cert.id, { p12Passphrase: e.target.value })}
                    placeholder={tr(dict, "dbOptionalPlaceholder", "Optional")}
                    aria-label={tr(dict, "clientCertP12Pass", "PKCS#12 Passphrase")}
                    className="flex-1 min-w-0 px-2 py-1 font-mono text-[11px] rounded border border-slate-700 bg-slate-950 text-slate-100 outline-none focus:border-indigo-500"
                  />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
