import type { AssertionResult, CollectionRunReport, CollectionRunStepResult } from "../types/api";
import type { HtmlTestReportOptions } from "../types/v090";

function escHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0 ms";
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

function methodBadgeClass(method: string): string {
  const m = method.trim().toUpperCase();
  if (m === "GET") return "m-get";
  if (m === "POST") return "m-post";
  if (m === "PUT" || m === "PATCH") return "m-warn";
  if (m === "DELETE") return "m-del";
  return "m-other";
}

function renderDonutSvg(passed: number, failed: number, passRate: number): string {
  const total = passed + failed;
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const passRatio = total > 0 ? passed / total : 0;
  const passArc = (passRatio * circumference).toFixed(2);
  const failArc = ((1 - passRatio) * circumference).toFixed(2);
  return `<svg class="donut" viewBox="0 0 120 120" width="120" height="120" role="img" aria-label="Pass rate ${passRate.toFixed(1)}%">
  <circle cx="60" cy="60" r="${radius}" fill="none" stroke="var(--track)" stroke-width="12" />
  ${total > 0 && failed > 0 ? `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="#f43f5e" stroke-width="12" stroke-dasharray="${failArc} ${circumference.toFixed(2)}" stroke-dashoffset="-${passArc}" transform="rotate(-90 60 60)" />` : ""}
  ${total > 0 && passed > 0 ? `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="#10b981" stroke-width="12" stroke-dasharray="${passArc} ${circumference.toFixed(2)}" transform="rotate(-90 60 60)" />` : ""}
  <text x="60" y="57" text-anchor="middle" fill="var(--fg)" font-size="18" font-weight="700">${passRate.toFixed(1)}%</text>
  <text x="60" y="74" text-anchor="middle" fill="var(--muted)" font-size="10">PASS RATE</text>
</svg>`;
}

function renderLatencyBarsSvg(steps: CollectionRunStepResult[]): string {
  if (steps.length === 0) {
    return `<svg class="bars" viewBox="0 0 420 60" width="100%" height="60" role="img" aria-label="No steps executed"><text x="210" y="34" text-anchor="middle" fill="var(--muted)" font-size="12">No executed steps</text></svg>`;
  }
  const sample = steps.slice(0, 12);
  const maxMs = Math.max(1, ...sample.map((s) => s.durationMs));
  const rowH = 22;
  const h = sample.length * rowH + 12;
  const rows = sample.map((s, idx) => {
    const y = 8 + idx * rowH;
    const barW = Math.max(4, Math.round((s.durationMs / maxMs) * 220));
    const label = s.requestName.length > 22 ? `${s.requestName.slice(0, 21)}...` : s.requestName;
    const color = s.passed ? "#10b981" : "#f43f5e";
    return `<g transform="translate(0,${y})">
      <text x="0" y="13" fill="var(--muted)" font-size="11">${escHtml(label)}</text>
      <rect x="148" y="3" width="${barW}" height="12" rx="4" fill="${color}" />
      <text x="${154 + barW}" y="13" fill="var(--fg)" font-size="11">${escHtml(formatDuration(s.durationMs))}</text>
    </g>`;
  }).join("");
  return `<svg class="bars" viewBox="0 0 440 ${h}" width="100%" height="${h}" role="img" aria-label="Step latency chart">${rows}</svg>`;
}

function renderAssertions(assertions: AssertionResult[]): string {
  if (assertions.length === 0) return `<p class="muted">No assertions configured for this step.</p>`;
  const rows = assertions.map((a) => `<tr>
    <td><span class="pill ${a.passed ? "p-pass" : "p-fail"}">${a.passed ? "PASS" : "FAIL"}</span></td>
    <td><code>${escHtml(a.kind)}</code></td>
    <td><code>${escHtml(a.target)}</code></td>
    <td><code>${escHtml(a.expected)}</code></td>
    <td><code>${escHtml(a.actual)}</code></td>
  </tr>`).join("");
  return `<table class="sub-table"><thead><tr><th>Status</th><th>Rule</th><th>Target</th><th>Expected</th><th>Actual</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderStepRow(step: CollectionRunStepResult, includePreview: boolean): string {
  const passedCount = step.assertions.filter((a) => a.passed).length;
  const totalCount = step.assertions.length;
  const statusLabel = step.status !== null ? `${step.status} ${step.statusText}`.trim() : "ERR";
  const statusCls = step.status !== null && step.status >= 200 && step.status < 400 ? "code-ok" : "code-err";
  const errorBox = step.error ? `<div class="err-box"><strong>Error:</strong> ${escHtml(step.error)}</div>` : "";
  const previewText = includePreview && step.responsePreview.trim()
    ? step.responsePreview.length > 2000
      ? `${step.responsePreview.slice(0, 2000)}\n... (truncated)`
      : step.responsePreview
    : "";
  const previewBox = previewText
    ? `<div class="preview-wrap"><div class="sub-title">Response Preview</div><pre>${escHtml(previewText)}</pre></div>`
    : "";
  const detailsOpen = step.passed ? "" : " open";

  return `<tr class="step-row" data-status="${step.passed ? "pass" : "fail"}">
  <td class="num">${step.stepIndex + 1}</td>
  <td><span class="badge ${methodBadgeClass(step.method)}">${escHtml(step.method.toUpperCase())}</span></td>
  <td>
    <div class="req-name">${escHtml(step.requestName)}</div>
    <div class="req-url"><code>${escHtml(step.resolvedUrl)}</code></div>
    <details class="step-detail"${detailsOpen}>
      <summary>Details (${passedCount}/${totalCount} assertions${step.error ? ", error" : ""})</summary>
      ${errorBox}
      ${renderAssertions(step.assertions)}
      ${previewBox}
    </details>
  </td>
  <td><span class="code-pill ${statusCls}">${escHtml(statusLabel)}</span></td>
  <td class="num">${escHtml(formatDuration(step.durationMs))}</td>
  <td class="num">${passedCount}/${totalCount}</td>
  <td><span class="pill ${step.passed ? "p-pass" : "p-fail"}">${step.passed ? "PASS" : "FAIL"}</span></td>
</tr>`;
}

const REPORT_CSS = `
:root{--bg:#0b1120;--panel:#111827;--card:#0f172a;--border:#1e293b;--fg:#e2e8f0;--muted:#94a3b8;--track:#1e293b;--code:#020617;--accent:#6366f1}
[data-theme="light"]{--bg:#f8fafc;--panel:#ffffff;--card:#ffffff;--border:#e2e8f0;--fg:#0f172a;--muted:#64748b;--track:#e2e8f0;--code:#f1f5f9;--accent:#4f46e5}
*{box-sizing:border-box}body{margin:0;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg)}
.wrap{max-width:1160px;margin:0 auto}
header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-bottom:18px;border-bottom:1px solid var(--border)}
h1{margin:0;font-size:22px}.meta{margin-top:6px;font-size:12px;color:var(--muted);display:flex;gap:12px;flex-wrap:wrap}
.controls{display:flex;gap:8px;align-items:center}
.btn{border:1px solid var(--border);background:var(--card);color:var(--fg);padding:6px 12px;border-radius:8px;cursor:pointer;font-size:12px;font-weight:600}
.btn.active{border-color:var(--accent);background:rgba(99,102,241,.16)}
.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:18px 0}
.kpi{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px 16px}
.kpi-label{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.kpi-val{font-size:24px;font-weight:700;margin-top:6px}.kpi-sub{font-size:11px;color:var(--muted);margin-top:4px}
.c-pass{color:#10b981}.c-fail{color:#f43f5e}.c-accent{color:#818cf8}
.charts{display:grid;grid-template-columns:220px 1fr;gap:14px;margin-bottom:18px}
.chart-card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px 16px;display:flex;flex-direction:column;justify-content:center}
.chart-card h2{margin:0 0 10px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
.donut-box{display:flex;align-items:center;justify-content:center}
.table-card{background:var(--card);border:1px solid var(--border);border-radius:12px;overflow:hidden}
.table-bar{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--border);gap:10px;flex-wrap:wrap}
.table-bar h2{margin:0;font-size:14px}
.tbl-scroll{overflow-x:auto}
table.main-tbl{width:100%;border-collapse:collapse;font-size:13px}
table.main-tbl th,table.main-tbl td{padding:10px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}
table.main-tbl th{background:var(--panel);font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
.num{font-variant-numeric:tabular-nums;white-space:nowrap}
.req-name{font-weight:600}.req-url{margin-top:3px;font-size:12px;color:var(--muted);word-break:break-all}
.badge{display:inline-block;padding:2px 7px;border-radius:5px;font-size:11px;font-weight:700;font-family:ui-monospace,monospace}
.m-get{background:rgba(16,185,129,.18);color:#34d399}.m-post{background:rgba(99,102,241,.22);color:#818cf8}
.m-warn{background:rgba(245,158,11,.2);color:#fbbf24}.m-del{background:rgba(244,63,94,.2);color:#fb7185}
.m-other{background:rgba(148,163,184,.2);color:#cbd5e1}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
.p-pass{background:rgba(16,185,129,.18);color:#34d399}.p-fail{background:rgba(244,63,94,.2);color:#fb7185}
.code-pill{font-family:ui-monospace,monospace;font-size:12px;padding:2px 6px;border-radius:5px;background:var(--code)}
.code-ok{color:#34d399}.code-err{color:#fb7185}
.step-detail{margin-top:8px;font-size:12px}.step-detail summary{cursor:pointer;color:var(--muted)}
.err-box{margin:8px 0;padding:8px 10px;border-radius:8px;background:rgba(244,63,94,.12);border:1px solid rgba(244,63,94,.35);color:#fda4af}
.sub-table{width:100%;border-collapse:collapse;margin-top:8px;font-size:12px}
.sub-table th,.sub-table td{border:1px solid var(--border);padding:5px 8px;text-align:left}
.sub-table th{background:var(--code);color:var(--muted)}
.preview-wrap{margin-top:8px}.sub-title{font-size:11px;color:var(--muted);margin-bottom:4px;font-weight:600}
pre{margin:0;padding:10px;border-radius:8px;background:var(--code);border:1px solid var(--border);overflow-x:auto;font-size:11px;line-height:1.45;max-height:220px}
.muted{color:var(--muted)}footer{margin-top:20px;text-align:center;font-size:12px;color:var(--muted)}
@media(max-width:780px){.charts{grid-template-columns:1fr}}
`;

const REPORT_SCRIPT = `<script>
(function(){
  var root=document.documentElement;
  var themeBtn=document.getElementById("themeBtn");
  if(themeBtn)themeBtn.addEventListener("click",function(){
    var next=root.getAttribute("data-theme")==="light"?"dark":"light";
    root.setAttribute("data-theme",next);
    themeBtn.textContent=next==="light"?"Dark Theme":"Light Theme";
  });
  document.querySelectorAll("[data-filter]").forEach(function(btn){
    btn.addEventListener("click",function(){
      var f=btn.getAttribute("data-filter");
      document.querySelectorAll("[data-filter]").forEach(function(b){b.classList.toggle("active",b===btn);});
      document.querySelectorAll(".step-row").forEach(function(row){
        var st=row.getAttribute("data-status");
        row.style.display=(f==="all"||st===f)?"":"none";
      });
    });
  });
})();
</script>`;

export function generateHtmlTestReport(
  report: CollectionRunReport,
  opts?: HtmlTestReportOptions
): string {
  const theme = opts?.theme === "light" ? "light" : "dark";
  const title = opts?.title?.trim() || `${report.collectionName} — Test Execution Report`;
  const generatedAt = opts?.generatedAtIso || new Date().toISOString();
  const includePreview = opts?.includeResponsePreviews ?? true;
  const denom = report.executedSteps > 0 ? report.executedSteps : report.totalSteps;
  const passRate = denom > 0 ? (report.passedSteps / denom) * 100 : 0;
  const assertRate = report.totalAssertions > 0
    ? `${report.passedAssertions}/${report.totalAssertions} (${((report.passedAssertions / report.totalAssertions) * 100).toFixed(0)}%)`
    : "0/0";
  const rowsHtml = report.steps.length > 0
    ? report.steps.map((s) => renderStepRow(s, includePreview)).join("\n")
    : `<tr><td colspan="7" class="muted">No steps were recorded in this run.</td></tr>`;

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(title)}</title>
<style>${REPORT_CSS}</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>${escHtml(title)}</h1>
      <div class="meta">
        <span>Collection: <strong>${escHtml(report.collectionName)}</strong></span>
        <span>Run ID: <code>${escHtml(report.runId)}</code></span>
        ${opts?.environmentName ? `<span>Environment: <strong>${escHtml(opts.environmentName)}</strong></span>` : ""}
        ${report.cancelled ? `<span class="pill p-fail">CANCELLED</span>` : ""}
        <span>Generated: ${escHtml(generatedAt)}</span>
      </div>
    </div>
    <div class="controls">
      <button type="button" id="themeBtn" class="btn">${theme === "light" ? "Dark Theme" : "Light Theme"}</button>
    </div>
  </header>

  <section class="kpi-grid">
    <div class="kpi"><div class="kpi-label">Total Steps</div><div class="kpi-val">${report.totalSteps}</div><div class="kpi-sub">Executed: ${report.executedSteps}</div></div>
    <div class="kpi"><div class="kpi-label">Passed</div><div class="kpi-val c-pass">${report.passedSteps}</div><div class="kpi-sub">Assertions: ${escHtml(assertRate)}</div></div>
    <div class="kpi"><div class="kpi-label">Failed</div><div class="kpi-val c-fail">${report.failedSteps}</div><div class="kpi-sub">${report.failedSteps === 0 ? "All checks green" : "Review failed steps below"}</div></div>
    <div class="kpi"><div class="kpi-label">Pass Rate</div><div class="kpi-val c-accent">${passRate.toFixed(1)}%</div><div class="kpi-sub">${report.cancelled ? "Run stopped early" : "Completed run"}</div></div>
    <div class="kpi"><div class="kpi-label">Total Duration</div><div class="kpi-val">${escHtml(formatDuration(report.totalDurationMs))}</div><div class="kpi-sub">Avg: ${escHtml(formatDuration(denom > 0 ? report.totalDurationMs / denom : 0))}</div></div>
  </section>

  <section class="charts">
    <div class="chart-card">
      <h2>Execution Summary</h2>
      <div class="donut-box">${renderDonutSvg(report.passedSteps, report.failedSteps, passRate)}</div>
    </div>
    <div class="chart-card">
      <h2>Step Latency Overview</h2>
      ${renderLatencyBarsSvg(report.steps)}
    </div>
  </section>

  <section class="table-card">
    <div class="table-bar">
      <h2>Step Results (${report.steps.length})</h2>
      <div class="controls">
        <button type="button" class="btn active" data-filter="all">All (${report.steps.length})</button>
        <button type="button" class="btn" data-filter="pass">Passed (${report.passedSteps})</button>
        <button type="button" class="btn" data-filter="fail">Failed (${report.failedSteps})</button>
      </div>
    </div>
    <div class="tbl-scroll">
      <table class="main-tbl">
        <thead><tr><th>#</th><th>Method</th><th>Request</th><th>Status</th><th>Duration</th><th>Assertions</th><th>Result</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  </section>
  <footer>Generated by ApiForge · Standalone Offline Test Report</footer>
</div>
${REPORT_SCRIPT}
</body>
</html>`;
}
