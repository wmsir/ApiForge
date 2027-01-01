import type { CiPipelineOptions, CiPipelineOutput, CiPipelineTarget } from "../types/v080";

export interface CiPipelineTargetMeta {
  target: CiPipelineTarget;
  label: string;
  filename: string;
  language: "yaml" | "groovy" | "bash";
}

export const CI_PIPELINE_TARGETS: readonly CiPipelineTargetMeta[] = [
  { target: "cloud_ci_yaml", label: "Cloud CI Workflow", filename: ".github/workflows/api-tests.yml", language: "yaml" },
  { target: "gitlab_ci", label: "GitLab CI", filename: ".gitlab-ci.yml", language: "yaml" },
  { target: "jenkinsfile", label: "Jenkinsfile", filename: "Jenkinsfile", language: "groovy" },
  { target: "shell", label: "Shell Script", filename: "run-api-tests.sh", language: "bash" },
];

function shQuote(value: string): string {
  const clean = value.replace(/[\r\n]/g, "").trim();
  if (/^[A-Za-z0-9_./:-]+$/.test(clean)) return clean;
  return `'${clean.replace(/'/g, "'\\''")}'`;
}

function yamlStr(value: string): string {
  const clean = value.replace(/[\r\n]/g, "").trim();
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function groovyStr(value: string): string {
  const clean = value.replace(/[\r\n]/g, "").trim();
  return `'${clean.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

interface ResolvedCiOpts {
  collectionPath: string;
  collectionName: string;
  envArg: string | null;
  junitPath: string | null;
  htmlPath: string | null;
  failOnError: boolean;
  timeoutMs: number | null;
  branch: string;
  scheduleCron: string | null;
  cliBinary: string;
  runCommand: string;
  reportDirs: string[];
}

function dirOf(filePath: string): string | null {
  const idx = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  if (idx <= 0) return null;
  return filePath.slice(0, idx);
}

function resolveOptions(opts: CiPipelineOptions): ResolvedCiOpts {
  const collectionPath = (opts.collectionPath || "").trim() || "collections/api-suite.apiforge.json";
  const collectionName = (opts.collectionName || "").trim() || "API Regression Suite";
  const envArg = (opts.envPath || opts.envName || "").trim() || null;
  const includeJunit = opts.includeJunit ?? true;
  const includeHtml = opts.includeHtml ?? true;
  const junitPath = includeJunit ? ((opts.junitReportPath || "").trim() || "reports/apiforge-junit.xml") : null;
  const htmlPath = includeHtml ? ((opts.htmlReportPath || "").trim() || "reports/apiforge-report.html") : null;
  const failOnError = opts.failOnError ?? true;
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? Math.round(opts.timeoutMs) : null;
  const branch = (opts.branch || "").trim() || "main";
  const scheduleCron = (opts.scheduleCron || "").trim() || null;
  const cliBinary = (opts.cliBinary || "").trim() || "apiforge-cli";

  const parts: string[] = [shQuote(cliBinary), "run", shQuote(collectionPath)];
  if (envArg) parts.push("--env", shQuote(envArg));
  if (junitPath) parts.push("--junit", shQuote(junitPath));
  if (htmlPath) parts.push("--html", shQuote(htmlPath));
  if (timeoutMs) parts.push("--timeout", String(timeoutMs));
  if (failOnError) parts.push("--fail-on-error");

  const dirs = new Set<string>();
  if (junitPath) {
    const d = dirOf(junitPath);
    if (d) dirs.add(d);
  }
  if (htmlPath) {
    const d = dirOf(htmlPath);
    if (d) dirs.add(d);
  }

  return {
    collectionPath,
    collectionName,
    envArg,
    junitPath,
    htmlPath,
    failOnError,
    timeoutMs,
    branch,
    scheduleCron,
    cliBinary,
    runCommand: parts.join(" "),
    reportDirs: Array.from(dirs),
  };
}

function renderCloudCiYaml(cfg: ResolvedCiOpts): string {
  const lines: string[] = [
    `name: ${yamlStr(`ApiForge - ${cfg.collectionName}`)}`,
    "",
    "on:",
    "  push:",
    `    branches: [${yamlStr(cfg.branch)}]`,
    "  pull_request:",
    `    branches: [${yamlStr(cfg.branch)}]`,
  ];
  if (cfg.scheduleCron) {
    lines.push("  schedule:", `    - cron: ${yamlStr(cfg.scheduleCron)}`);
  }
  lines.push(
    "  workflow_dispatch:",
    "",
    "jobs:",
    "  api-tests:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Checkout repository",
    "        uses: actions/checkout@v4",
    "",
    "      - name: Prepare report directory",
    `        run: ${cfg.reportDirs.length > 0 ? `mkdir -p ${cfg.reportDirs.map(shQuote).join(" ")}` : "mkdir -p reports"}`,
    "",
    "      - name: Execute ApiForge test suite",
    `        run: ${cfg.runCommand}`,
  );
  const artifacts = [cfg.junitPath, cfg.htmlPath].filter((x): x is string => Boolean(x));
  if (artifacts.length > 0) {
    lines.push(
      "",
      "      - name: Upload test reports",
      "        if: always()",
      "        uses: actions/upload-artifact@v4",
      "        with:",
      "          name: apiforge-test-reports",
      "          path: |",
      ...artifacts.map((p) => `            ${p}`),
    );
  }
  return `${lines.join("\n")}\n`;
}

function renderGitLabCi(cfg: ResolvedCiOpts): string {
  const mkdirCmd = cfg.reportDirs.length > 0 ? `mkdir -p ${cfg.reportDirs.map(shQuote).join(" ")}` : "mkdir -p reports";
  const artifacts = [cfg.junitPath, cfg.htmlPath].filter((x): x is string => Boolean(x));
  const lines: string[] = [
    "stages:",
    "  - api_test",
    "",
    "apiforge_api_tests:",
    "  stage: api_test",
    "  image: alpine:3.20",
    "  script:",
    `    - ${mkdirCmd}`,
    `    - ${cfg.runCommand}`,
  ];
  if (artifacts.length > 0) {
    lines.push(
      "  artifacts:",
      "    when: always",
      "    expire_in: 14 days",
      "    paths:",
      ...artifacts.map((p) => `      - ${p}`),
    );
    if (cfg.junitPath) {
      lines.push("    reports:", `      junit: ${cfg.junitPath}`);
    }
  }
  lines.push("  rules:", `    - if: '$CI_COMMIT_BRANCH == ${groovyStr(cfg.branch)}'`, '    - if: $CI_PIPELINE_SOURCE == "merge_request_event"');
  return `${lines.join("\n")}\n`;
}

function renderJenkinsfile(cfg: ResolvedCiOpts): string {
  const mkdirCmd = cfg.reportDirs.length > 0 ? `mkdir -p ${cfg.reportDirs.map(shQuote).join(" ")}` : "mkdir -p reports";
  const postLines: string[] = [];
  if (cfg.junitPath) {
    postLines.push(`      junit allowEmptyResults: true, testResults: ${groovyStr(cfg.junitPath)}`);
  }
  const archive = [cfg.junitPath, cfg.htmlPath].filter((x): x is string => Boolean(x));
  if (archive.length > 0) {
    postLines.push(`      archiveArtifacts artifacts: ${groovyStr(archive.join(", "))}, allowEmptyArchive: true`);
  }
  const lines: string[] = [
    "pipeline {",
    "  agent any",
    "  stages {",
    "    stage('Run API Tests') {",
    "      steps {",
    `        sh ${groovyStr(`${mkdirCmd} && ${cfg.runCommand}`)}`,
    "      }",
    "    }",
    "  }",
  ];
  if (postLines.length > 0) {
    lines.push("  post {", "    always {", ...postLines, "    }", "  }");
  }
  lines.push("}");
  return `${lines.join("\n")}\n`;
}

function renderShellScript(cfg: ResolvedCiOpts): string {
  const mkdirCmd = cfg.reportDirs.length > 0 ? `mkdir -p ${cfg.reportDirs.map(shQuote).join(" ")}` : "mkdir -p reports";
  const lines: string[] = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "",
    `# ApiForge automated suite: ${cfg.collectionName}`,
    mkdirCmd,
    cfg.runCommand,
    "",
  ];
  if (cfg.junitPath) lines.push(`echo "JUnit report: ${cfg.junitPath}"`);
  if (cfg.htmlPath) lines.push(`echo "HTML report: ${cfg.htmlPath}"`);
  return `${lines.join("\n")}\n`;
}

export function generateCiPipeline(target: CiPipelineTarget, opts: CiPipelineOptions): CiPipelineOutput {
  const cfg = resolveOptions(opts);
  const flags = [
    cfg.envArg ? `env=${cfg.envArg}` : null,
    cfg.junitPath ? "JUnit" : null,
    cfg.htmlPath ? "HTML" : null,
    cfg.failOnError ? "fail-on-error" : null,
  ].filter((x): x is string => Boolean(x));

  switch (target) {
    case "cloud_ci_yaml":
      return {
        target,
        label: "Cloud CI Workflow",
        filename: ".github/workflows/api-tests.yml",
        language: "yaml",
        content: renderCloudCiYaml(cfg),
        summary: `Cloud CI Workflow targeting ${cfg.collectionPath} (${flags.join(", ") || "default"}).`,
      };
    case "gitlab_ci":
      return {
        target,
        label: "GitLab CI",
        filename: ".gitlab-ci.yml",
        language: "yaml",
        content: renderGitLabCi(cfg),
        summary: `GitLab CI pipeline targeting ${cfg.collectionPath} (${flags.join(", ") || "default"}).`,
      };
    case "jenkinsfile":
      return {
        target,
        label: "Jenkinsfile",
        filename: "Jenkinsfile",
        language: "groovy",
        content: renderJenkinsfile(cfg),
        summary: `Declarative Jenkinsfile targeting ${cfg.collectionPath} (${flags.join(", ") || "default"}).`,
      };
    case "shell":
      return {
        target,
        label: "Shell Script",
        filename: "run-api-tests.sh",
        language: "bash",
        content: renderShellScript(cfg),
        summary: `Executable shell runner targeting ${cfg.collectionPath} (${flags.join(", ") || "default"}).`,
      };
  }
}
