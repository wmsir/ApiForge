import { Cpu, Server } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { I18nDict, Locale } from "../../i18n";
import {
  mcpServerListAudit,
  mcpServerStatus,
  subscribeMcpAudit,
} from "../../services/mcpBridge";
import { extractErrorMessage } from "../../services/tauriBridge";
import type { EnvVariable } from "../../types/api";
import {
  DEFAULT_MCP_SERVER_CONFIG,
  type McpAuditEntry,
  type McpServerStatus,
} from "../../types/mcp";
import { type BatchQueue, createBatchQueue, prependBounded } from "../../utils/batchQueue";
import { McpClientPanel } from "./McpClientPanel";
import { McpServerPanel } from "./McpServerPanel";

const MAX_AUDIT_ENTRIES = 200;

export interface McpWorkbenchProps {
  dict: I18nDict;
  locale: Locale;
  envVariables: EnvVariable[];
  onWorkspaceChanged?: () => void;
  onNotify: (msg: string) => void;
}

const INITIAL_SERVER_STATUS: McpServerStatus = {
  running: false,
  port: DEFAULT_MCP_SERVER_CONFIG.port,
  endpointUrl: `http://127.0.0.1:${DEFAULT_MCP_SERVER_CONFIG.port}/mcp`,
  authToken: "",
  config: DEFAULT_MCP_SERVER_CONFIG,
  activeSessions: 0,
  totalRequests: 0,
  rejectedRequests: 0,
};

export function McpWorkbench({
  dict,
  locale,
  envVariables,
  onNotify,
}: McpWorkbenchProps) {
  const [tab, setTab] = useState<"server" | "client">("server");
  const [serverStatus, setServerStatus] = useState<McpServerStatus>(INITIAL_SERVER_STATUS);
  const [auditEntries, setAuditEntries] = useState<McpAuditEntry[]>([]);
  const auditQueueRef = useRef<BatchQueue<McpAuditEntry> | null>(null);

  useEffect(() => {
    let active = true;
    let unlistenAudit: (() => void) | null = null;

    const refreshStatus = () => {
      void mcpServerStatus()
        .then((next) => {
          if (active) setServerStatus(next);
        })
        .catch(() => undefined);
    };

    const queue = createBatchQueue<McpAuditEntry>((batch) => {
      if (!active) return;
      setAuditEntries((prev) => prependBounded(prev, batch, MAX_AUDIT_ENTRIES));
      refreshStatus();
    });
    auditQueueRef.current = queue;

    void Promise.all([mcpServerStatus(), mcpServerListAudit()])
      .then(([status, entries]) => {
        if (!active) return;
        setServerStatus(status);
        setAuditEntries(entries.slice(0, MAX_AUDIT_ENTRIES));
      })
      .catch((err: unknown) => {
        if (active) onNotify(extractErrorMessage(err));
      });

    void subscribeMcpAudit((entry) => {
      queue.push(entry);
    }).then((fn) => {
      if (active) unlistenAudit = fn;
      else fn();
    });

    return () => {
      active = false;
      queue.dispose();
      auditQueueRef.current = null;
      unlistenAudit?.();
    };
  }, [onNotify]);

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <div className="px-3 py-2 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded-lg border border-slate-800">
          <button
            type="button"
            onClick={() => setTab("server")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
              tab === "server"
                ? "bg-indigo-500 text-white"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            <span>{dict.mcpServerTab}</span>
            {serverStatus.running && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("client")}
            className={`px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
              tab === "client"
                ? "bg-indigo-500 text-white"
                : "text-slate-400 hover:text-slate-100"
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>{dict.mcpClientTab}</span>
          </button>
        </div>

        <span
          className={`px-2 py-0.5 rounded-full text-[11px] font-mono border ${
            serverStatus.running
              ? "bg-emerald-950 text-emerald-400 border-emerald-500/40"
              : "bg-slate-800 text-slate-400 border-slate-700"
          }`}
        >
          {serverStatus.running
            ? `${dict.mcpRunning} :${serverStatus.port}`
            : dict.mcpStopped}
        </span>
      </div>

      <div className={tab === "server" ? "flex-1 flex flex-col min-h-0 min-w-0" : "hidden"}>
        <McpServerPanel
          dict={dict}
          locale={locale}
          status={serverStatus}
          auditEntries={auditEntries}
          onStatusChange={setServerStatus}
          onClearAuditLocal={() => {
            auditQueueRef.current?.clear();
            setAuditEntries([]);
          }}
          onNotify={onNotify}
        />
      </div>

      <div className={tab === "client" ? "flex-1 flex flex-col min-h-0 min-w-0" : "hidden"}>
        <McpClientPanel
          dict={dict}
          locale={locale}
          envVariables={envVariables}
          localServerStatus={serverStatus}
          onNotify={onNotify}
        />
      </div>
    </div>
  );
}
