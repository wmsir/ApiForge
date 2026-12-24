import type { BenchmarkReport, EnvVariable, HttpRequestSpec } from "../types/api";
import { redactSecrets } from "./interpolation";

export function formatBenchmarkMarkdown(
  request: HttpRequestSpec,
  report: BenchmarkReport,
  envVars: EnvVariable[]
): string {
  const safeUrl = redactSecrets(request.url, envVars, "<REDACTED>");
  const errorPct =
    report.completed > 0 ? ((report.failed / report.completed) * 100).toFixed(2) : "0.00";
  const histRows = Object.entries(report.statusHistogram)
    .map(([code, count]) => `| \`${code}\` | ${count} |`)
    .join("\n");

  return [
    `# ApiForge Load Benchmark Report`,
    "",
    `- **Target**: \`${request.method.toUpperCase()} ${safeUrl}\``,
    `- **Completed**: ${report.completed} / ${report.totalRequests}${report.cancelled ? " (Cancelled)" : ""}`,
    `- **Elapsed**: ${report.elapsedMs} ms`,
    `- **Throughput (QPS)**: ${report.qps} req/s`,
    `- **Success / Failed**: ${report.succeeded} / ${report.failed} (${errorPct}% error rate)`,
    "",
    "## Latency Percentiles",
    "",
    "| Metric | Value (ms) |",
    "|--------|------------|",
    `| Min | ${report.minMs} |`,
    `| Avg | ${report.avgMs} |`,
    `| P50 | ${report.p50Ms} |`,
    `| P95 | ${report.p95Ms} |`,
    `| P99 | ${report.p99Ms} |`,
    `| Max | ${report.maxMs} |`,
    "",
    "## Status Code Histogram",
    "",
    "| Status | Count |",
    "|--------|-------|",
    histRows || "| (none) | 0 |",
    "",
  ].join("\n");
}

export function formatBenchmarkJson(
  request: HttpRequestSpec,
  report: BenchmarkReport,
  envVars: EnvVariable[]
): string {
  return JSON.stringify(
    {
      target: {
        name: request.name,
        method: request.method,
        url: redactSecrets(request.url, envVars, "<REDACTED>"),
      },
      report,
    },
    null,
    2
  );
}
