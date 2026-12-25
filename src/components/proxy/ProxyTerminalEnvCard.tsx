import { Check, Copy, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { I18nDict } from "../../i18n";
import { copyTextToClipboard, extractErrorMessage } from "../../services/tauriBridge";

export interface ProxyTerminalEnvCardProps {
  dict: I18nDict;
  proxyPort: number;
  caCertPath?: string;
  onNotify: (msg: string) => void;
}

type ShellTabId = "bash" | "powershell" | "cmd" | "runtimes";

const tr = (dict: I18nDict, key: string, fallback: string): string =>
  (dict as Record<string, string>)[key] || fallback;

function buildCommands(tab: ShellTabId, port: number, caPath: string): string {
  const httpProxy = `http://127.0.0.1:${port}`;
  const socksProxy = `socks5://127.0.0.1:${port}`;
  const cert = caPath || "/path/to/ApiForge-Root-CA.crt";

  if (tab === "bash") {
    return [
      `export HTTP_PROXY="${httpProxy}"`,
      `export HTTPS_PROXY="${httpProxy}"`,
      `export ALL_PROXY="${socksProxy}"`,
      `export SSL_CERT_FILE="${cert}"`,
      `export NODE_EXTRA_CA_CERTS="${cert}"`,
    ].join("\n");
  }

  if (tab === "powershell") {
    return [
      `$env:HTTP_PROXY = "${httpProxy}"`,
      `$env:HTTPS_PROXY = "${httpProxy}"`,
      `$env:ALL_PROXY = "${socksProxy}"`,
      `$env:SSL_CERT_FILE = "${cert}"`,
      `$env:NODE_EXTRA_CA_CERTS = "${cert}"`,
    ].join("\n");
  }

  if (tab === "cmd") {
    return [
      `set HTTP_PROXY=${httpProxy}`,
      `set HTTPS_PROXY=${httpProxy}`,
      `set ALL_PROXY=${socksProxy}`,
      `set SSL_CERT_FILE=${cert}`,
      `set NODE_EXTRA_CA_CERTS=${cert}`,
    ].join("\n");
  }

  return [
    "# Node.js",
    `NODE_EXTRA_CA_CERTS="${cert}" HTTP_PROXY="${httpProxy}" HTTPS_PROXY="${httpProxy}" node app.js`,
    "",
    "# Python (requests / httpx / urllib)",
    `SSL_CERT_FILE="${cert}" REQUESTS_CA_BUNDLE="${cert}" HTTPS_PROXY="${httpProxy}" python app.py`,
    "",
    "# Go",
    `SSL_CERT_FILE="${cert}" HTTP_PROXY="${httpProxy}" HTTPS_PROXY="${httpProxy}" ALL_PROXY="${socksProxy}" go run .`,
  ].join("\n");
}

function buildUnsetCommand(tab: ShellTabId): string {
  if (tab === "powershell") {
    return "Remove-Item Env:HTTP_PROXY,Env:HTTPS_PROXY,Env:ALL_PROXY,Env:SSL_CERT_FILE,Env:NODE_EXTRA_CA_CERTS -ErrorAction SilentlyContinue";
  }
  if (tab === "cmd") {
    return "set HTTP_PROXY=& set HTTPS_PROXY=& set ALL_PROXY=& set SSL_CERT_FILE=& set NODE_EXTRA_CA_CERTS=";
  }
  return "unset HTTP_PROXY HTTPS_PROXY ALL_PROXY SSL_CERT_FILE NODE_EXTRA_CA_CERTS";
}

export function ProxyTerminalEnvCard({
  dict,
  proxyPort,
  caCertPath,
  onNotify,
}: ProxyTerminalEnvCardProps) {
  const [activeTab, setActiveTab] = useState<ShellTabId>("bash");
  const [copiedKey, setCopiedKey] = useState<"main" | "unset" | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const safePort = Number.isFinite(proxyPort) && proxyPort > 0 ? Math.min(65535, Math.floor(proxyPort)) : 8888;
  const trimmedCa = caCertPath?.trim() ?? "";

  const tabs: readonly { id: ShellTabId; label: string }[] = [
    { id: "bash", label: tr(dict, "proxyTermTabBash", "Bash / Zsh") },
    { id: "powershell", label: tr(dict, "proxyTermTabPowerShell", "PowerShell") },
    { id: "cmd", label: tr(dict, "proxyTermTabCmd", "CMD") },
    { id: "runtimes", label: tr(dict, "proxyTermTabRuntimes", "Node / Python / Go") },
  ];

  const snippet = useMemo(
    () => buildCommands(activeTab, safePort, trimmedCa),
    [activeTab, safePort, trimmedCa]
  );

  const unsetSnippet = useMemo(() => buildUnsetCommand(activeTab), [activeTab]);

  const handleCopy = (kind: "main" | "unset", text: string) => {
    void copyTextToClipboard(text)
      .then(() => {
        setCopiedKey(kind);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopiedKey(null), 1500);
        onNotify(dict.copied);
      })
      .catch((err) => onNotify(extractErrorMessage(err)));
  };

  return (
    <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/60 space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 font-semibold text-slate-100">
            <Terminal className="w-4 h-4 text-indigo-400 shrink-0" />
            <span>{tr(dict, "proxyTermEnvTitle", "Terminal & CLI Proxy Environment")}</span>
            <span className="px-1.5 py-0.5 rounded border border-indigo-500/30 bg-indigo-950/50 font-mono text-[10px] text-indigo-300">
              127.0.0.1:{safePort}
            </span>
          </div>
          <p className="text-[11px] text-slate-400">
            {tr(
              dict,
              "proxyTermEnvHint",
              "Paste into your terminal to route CLI tools and SDK scripts through the local HTTP/SOCKS5 capture proxy with Root CA trust."
            )}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeTab !== "runtimes" && (
            <button
              type="button"
              onClick={() => handleCopy("unset", unsetSnippet)}
              aria-label={tr(dict, "proxyTermCopyUnset", "Copy Reset Command")}
              className="px-2.5 py-1 rounded-md border border-slate-700 bg-slate-950 text-slate-300 hover:border-indigo-500/60 inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedKey === "unset" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{tr(dict, "proxyTermResetBtn", "Copy Unset")}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => handleCopy("main", snippet)}
            aria-label={tr(dict, "proxyTermCopyBtn", "Copy Env Commands")}
            className="px-2.5 py-1 rounded-md bg-indigo-500 hover:bg-indigo-600 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            {copiedKey === "main" ? <Check className="w-3.5 h-3.5 text-emerald-200" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedKey === "main" ? dict.copied : dict.copyCode}</span>
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap" role="tablist" aria-label={tr(dict, "proxyTermEnvTitle", "Terminal & CLI Proxy Environment")}>
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer ${
              activeTab === tab.id
                ? "bg-indigo-500 text-white border-indigo-500"
                : "bg-slate-950 text-slate-300 border-slate-700 hover:border-indigo-500/50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <pre className="p-3 rounded-lg border border-slate-800 bg-slate-950 text-[11px] font-mono text-emerald-300 overflow-x-auto whitespace-pre leading-relaxed">
        {snippet}
      </pre>

      {!trimmedCa && (
        <div className="text-[11px] text-amber-400">
          {tr(
            dict,
            "proxyTermNoCaHint",
            "Root CA path not loaded yet — replace the placeholder path with your exported ApiForge Root CA certificate for HTTPS MITM."
          )}
        </div>
      )}
    </div>
  );
}
