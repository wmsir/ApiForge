import type { AppInfo, AppSettings, CollectionFile, EnvironmentsFile, LicenseStatus, RuntimeInfo } from "../types/api";

export interface DiagnosticsInput {
  appInfo: AppInfo | null;
  runtimeInfo: RuntimeInfo | null;
  settings: AppSettings;
  license: LicenseStatus;
  collections: CollectionFile[];
  environments: EnvironmentsFile;
  cookieCount: number;
  historyCount: number;
}

/**
 * Generates a strictly sanitized diagnostics JSON report with zero URLs,
 * headers, request bodies, tokens, cookies, or environment variable values.
 */
export function buildSanitizedDiagnosticsReport(input: DiagnosticsInput): string {
  const totalRequests = input.collections.reduce((sum, c) => sum + c.requests.length, 0);
  const totalEnvVars = input.environments.profiles.reduce((sum, p) => sum + p.variables.length, 0);
  const report = {
    generatedAt: new Date().toISOString(),
    app: {
      name: input.appInfo?.name ?? "ApiForge",
      version: input.appInfo?.version ?? "0.2.4",
      identifier: input.appInfo?.identifier ?? "cn.fwpt.apiforge",
    },
    runtime: input.runtimeInfo
      ? {
          os: input.runtimeInfo.os,
          arch: input.runtimeInfo.arch,
          channel: input.runtimeInfo.channel,
        }
      : { os: "unknown", arch: "", channel: "web" },
    settings: {
      theme: input.settings.theme,
      locale: input.settings.locale,
      defaultTimeoutMs: input.settings.defaultTimeoutMs,
      followRedirects: input.settings.followRedirects,
      proxyPort: input.settings.proxyPort,
      mockPort: input.settings.mockPort,
      proxyExcludeHostCount: input.settings.proxyExcludeHosts?.length ?? 0,
      autoCheckUpdates: input.settings.autoCheckUpdates,
      telemetryEnabled: input.settings.telemetryEnabled,
    },
    license: {
      state: input.license.state,
      edition: input.license.edition,
      devKeyBuild: input.license.devKeyBuild,
    },
    workspaceMetrics: {
      collectionCount: input.collections.length,
      requestCount: totalRequests,
      environmentProfileCount: input.environments.profiles.length,
      environmentVarCount: totalEnvVars,
      sessionCookieCount: input.cookieCount,
      historyEntryCount: input.historyCount,
    },
    redactionNotice:
      "All workspace paths, API URLs, headers, cookies, tokens, and environment variable values are intentionally omitted.",
  };
  return JSON.stringify(report, null, 2);
}
