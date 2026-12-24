import type {
  CollectionRunReport,
  CollectionRunStepResult,
  EnvVariable,
} from "../types/api";

export interface RunnerDataset {
  sourceName: string;
  format: "csv" | "json";
  columns: string[];
  rows: Record<string, string>[];
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
  return rows;
}

/** Parses either a JSON array of objects or an RFC 4180 CSV document into runner dataset rows. */
export function parseRunnerDataset(raw: string, sourceName = "dataset"): RunnerDataset {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Dataset is empty");
  }
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("JSON dataset must be a non-empty array of objects");
    }
    const colSet = new Set<string>();
    const rows: Record<string, string>[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error("Each JSON dataset entry must be an object");
      }
      const record: Record<string, string> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        const key = k.trim();
        if (!key) continue;
        colSet.add(key);
        record[key] = v === null || v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
      }
      rows.push(record);
    }
    return { sourceName, format: "json", columns: Array.from(colSet), rows };
  }

  const grid = parseCsvLines(trimmed);
  if (grid.length < 2) {
    throw new Error("CSV dataset needs a header row and at least one data row");
  }
  const header = (grid[0] ?? []).map((h) => h.trim()).filter((h) => h.length > 0);
  if (header.length === 0) {
    throw new Error("CSV header row is empty");
  }
  const rows = grid.slice(1).map((cells) => {
    const rec: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) {
      const col = header[i]!;
      rec[col] = (cells[i] ?? "").trim();
    }
    return rec;
  });
  return { sourceName, format: "csv", columns: header, rows };
}

/** Merges a single iteration's dataset row into base environment variables (row overrides matching keys). */
export function mergeRowIntoEnvVars(
  baseVars: EnvVariable[],
  row: Record<string, string> | undefined,
  iterationIndex: number
): EnvVariable[] {
  const map = new Map<string, EnvVariable>();
  for (const v of baseVars) {
    map.set(v.key, { ...v });
  }
  map.set("__iteration", {
    key: "__iteration",
    value: String(iterationIndex + 1),
    secret: false,
    enabled: true,
  });
  if (row) {
    for (const [key, value] of Object.entries(row)) {
      const existing = map.get(key);
      map.set(key, {
        key,
        value,
        secret: existing?.secret ?? false,
        enabled: true,
      });
    }
  }
  return Array.from(map.values());
}

function escapeXml(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Combines multiple per-iteration `CollectionRunReport` instances into a single unified report. */
export function aggregateIterationReports(
  reports: CollectionRunReport[]
): CollectionRunReport {
  if (reports.length === 1 && reports[0]) return reports[0];
  const first = reports[0]!;
  const last = reports[reports.length - 1]!;
  const steps: CollectionRunStepResult[] = [];
  let totalSteps = 0;
  let executedSteps = 0;
  let passedSteps = 0;
  let failedSteps = 0;
  let totalAssertions = 0;
  let passedAssertions = 0;
  let totalDurationMs = 0;
  let cancelled = false;

  reports.forEach((rep, iterIdx) => {
    totalSteps += rep.totalSteps;
    executedSteps += rep.executedSteps;
    passedSteps += rep.passedSteps;
    failedSteps += rep.failedSteps;
    totalAssertions += rep.totalAssertions;
    passedAssertions += rep.passedAssertions;
    totalDurationMs += rep.totalDurationMs;
    if (rep.cancelled) cancelled = true;
    for (const s of rep.steps) {
      steps.push({
        ...s,
        stepIndex: steps.length,
        requestName: `[#${iterIdx + 1}] ${s.requestName}`,
      });
    }
  });

  const mdRows = steps
    .map(
      (s) =>
        `| ${s.stepIndex + 1} | \`${s.method}\` | ${s.requestName} | \`${s.status ?? "ERR"}\` | ${s.durationMs} ms | **${s.passed ? "PASS" : "FAIL"}** |`
    )
    .join("\n");
  const markdownReport =
    `# ApiForge Data-Driven Run Report — ${first.collectionName}\n\n` +
    `- **Iterations**: ${reports.length}\n` +
    `- **Steps**: ${passedSteps}/${totalSteps} passed (${failedSteps} failed)\n` +
    `- **Assertions**: ${passedAssertions}/${totalAssertions} passed\n` +
    `- **Total Duration**: ${totalDurationMs} ms\n\n` +
    `| # | Method | Name | Status | Latency | Result |\n|---|--------|------|--------|---------|--------|\n${mdRows}\n`;

  const cases = steps
    .map((s) => {
      const name = escapeXml(`${s.method} ${s.requestName}`);
      const sec = (s.durationMs / 1000).toFixed(3);
      if (s.passed) return `    <testcase name="${name}" time="${sec}" />`;
      const msg = escapeXml(s.error ?? `HTTP ${s.status ?? "ERR"}`);
      return `    <testcase name="${name}" time="${sec}"><failure message="${msg}" /></testcase>`;
    })
    .join("\n");
  const junitXml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<testsuites name="ApiForge" tests="${totalSteps}" failures="${failedSteps}">\n` +
    `  <testsuite name="${escapeXml(first.collectionName)}" tests="${executedSteps}" failures="${failedSteps}">\n` +
    `${cases}\n  </testsuite>\n</testsuites>\n`;

  return {
    runId: last.runId,
    collectionId: first.collectionId,
    collectionName: first.collectionName,
    cancelled,
    totalSteps,
    executedSteps,
    passedSteps,
    failedSteps,
    totalAssertions,
    passedAssertions,
    totalDurationMs,
    steps,
    finalVars: last.finalVars,
    markdownReport,
    junitXml,
  };
}
