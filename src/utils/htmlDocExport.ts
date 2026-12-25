import type {
  AuthConfig,
  BodyConfig,
  CollectionFile,
  EnvVariable,
  HttpRequestSpec,
  KeyValueItem,
} from "../types/api";
import { buildRequestFolderTree, type FolderTreeNode } from "./folderTree";
import { interpolateTemplate, redactSecrets, SECRET_MASK } from "./interpolation";

const SENSITIVE_HEADER_RE = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|x-auth-token)$/i;

function escHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeJsonForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function sanitizeText(raw: string, envVars: EnvVariable[], maskSecrets: boolean): string {
  const interpolated = interpolateTemplate(raw, envVars, {
    preserveSecretPlaceholders: maskSecrets,
    resolveDynamic: false,
  });
  return maskSecrets ? redactSecrets(interpolated, envVars) : interpolated;
}

function maskAuth(auth: AuthConfig, envVars: EnvVariable[], maskSecrets: boolean): string {
  const show = (v: string) => (maskSecrets && v.trim() ? SECRET_MASK : sanitizeText(v, envVars, maskSecrets));
  switch (auth.type) {
    case "none": return "None";
    case "inherit": return "Inherit from collection";
    case "bearer": return `Bearer Token (${show(auth.token) || "empty"})`;
    case "basic": return `Basic Auth (user: ${sanitizeText(auth.username, envVars, maskSecrets)}, pass: ${show(auth.password)})`;
    case "api_key": return `API Key (${auth.in_location}: ${auth.key} = ${show(auth.value)})`;
    case "aws_sigv4": return `AWS SigV4 (region: ${auth.region}, service: ${auth.service})`;
    case "jwt_bearer": return `JWT Bearer (${auth.algorithm}, ${auth.in_location})`;
    case "digest": return `Digest Auth (${auth.algorithm}, user: ${sanitizeText(auth.username, envVars, maskSecrets)})`;
    case "hawk": return `Hawk Auth (${auth.algorithm}, id: ${sanitizeText(auth.id, envVars, maskSecrets)})`;
    case "ntlm": return `NTLM Auth (domain: ${auth.domain}, user: ${sanitizeText(auth.username, envVars, maskSecrets)})`;
    case "oauth1": return `OAuth 1.0a (${auth.signatureMethod}, consumerKey: ${sanitizeText(auth.consumerKey, envVars, maskSecrets)})`;
    case "akamai_edgegrid": return `Akamai EdgeGrid (clientToken: ${sanitizeText(auth.clientToken, envVars, maskSecrets)})`;
  }
}

function serializeBody(body: BodyConfig, envVars: EnvVariable[], maskSecrets: boolean): { mode: string; text: string } {
  switch (body.mode) {
    case "none": return { mode: "none", text: "" };
    case "json": return { mode: "json", text: sanitizeText(body.content, envVars, maskSecrets) };
    case "raw": return { mode: body.content_type || "raw", text: sanitizeText(body.content, envVars, maskSecrets) };
    case "form":
      return {
        mode: "application/x-www-form-urlencoded",
        text: body.fields.filter((f) => f.enabled && f.key).map((f) => `${f.key}=${sanitizeText(f.value, envVars, maskSecrets)}`).join("&"),
      };
    case "multipart":
      return {
        mode: "multipart/form-data",
        text: body.fields.filter((f) => f.enabled && f.key).map((f) => `${f.key} (${f.fieldType}): ${sanitizeText(f.value, envVars, maskSecrets)}`).join("\n"),
      };
    case "graphql":
      return {
        mode: "graphql",
        text: JSON.stringify({ query: sanitizeText(body.query, envVars, maskSecrets), variables: sanitizeText(body.variables, envVars, maskSecrets) }, null, 2),
      };
  }
}

function renderKvTable(title: string, items: KeyValueItem[], envVars: EnvVariable[], maskSecrets: boolean, maskSensitiveHeaders = false): string {
  const active = items.filter((i) => i.enabled && i.key.trim());
  if (active.length === 0) return "";
  const rows = active.map((i) => {
    const val = maskSecrets && maskSensitiveHeaders && SENSITIVE_HEADER_RE.test(i.key.trim())
      ? SECRET_MASK
      : sanitizeText(i.value, envVars, maskSecrets);
    return `<tr><td><code>${escHtml(i.key)}</code></td><td><code>${escHtml(val)}</code></td></tr>`;
  }).join("");
  return `<h4>${escHtml(title)}</h4><table class="kv"><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderSidebarTree(node: FolderTreeNode, depth = 0): string {
  let html = "";
  for (const folder of node.folders) {
    html += `<div class="folder" data-folder="${escHtml(folder.name.toLowerCase())}" style="padding-left:${depth * 10}px"><div class="folder-title">${escHtml(folder.name)}</div>${renderSidebarTree(folder, depth + 1)}</div>`;
  }
  for (const item of node.requests) {
    const m = item.request.method.toUpperCase();
    html += `<a class="nav-item" href="#ep-${escHtml(item.request.id)}" data-search="${escHtml(`${m} ${item.request.name} ${item.request.url}`.toLowerCase())}" style="padding-left:${8 + depth * 10}px"><span class="badge m-${escHtml(m.toLowerCase())}">${escHtml(m)}</span><span class="nav-name">${escHtml(item.leafName)}</span></a>`;
  }
  return html;
}

function renderEndpointCard(
  req: HttpRequestSpec,
  envVars: EnvVariable[],
  maskSecrets: boolean
): { html: string; runnerMeta: { id: string; method: string; url: string; headers: Record<string, string>; body: string } } {
  const method = req.method.toUpperCase();
  const cleanUrl = sanitizeText(req.url, envVars, maskSecrets);
  const bodyInfo = serializeBody(req.body, envVars, maskSecrets);
  const statusPill = req.statusTag ? `<span class="status-tag st-${escHtml(req.statusTag)}">${escHtml(req.statusTag)}</span>` : "";
  const desc = req.description?.trim() ? `<p class="desc">${escHtml(sanitizeText(req.description, envVars, maskSecrets))}</p>` : "";

  const headersObj: Record<string, string> = {};
  for (const h of req.headers) {
    if (!h.enabled || !h.key.trim()) continue;
    headersObj[h.key.trim()] = maskSecrets && SENSITIVE_HEADER_RE.test(h.key.trim())
      ? SECRET_MASK
      : sanitizeText(h.value, envVars, maskSecrets);
  }
  if (req.body.mode === "json" && !Object.keys(headersObj).some((k) => k.toLowerCase() === "content-type")) {
    headersObj["Content-Type"] = "application/json";
  }

  const examplesHtml = (req.examples ?? []).length > 0
    ? `<h4>Saved Response Examples</h4>` + (req.examples ?? []).map((ex) =>
        `<details class="example"><summary><span class="code-pill">${ex.status} ${escHtml(ex.statusText)}</span> ${escHtml(ex.name)}</summary><pre>${escHtml(maskSecrets ? redactSecrets(ex.body, envVars) : ex.body)}</pre></details>`
      ).join("")
    : "";

  const bodySection = bodyInfo.mode !== "none"
    ? `<h4>Body <span class="muted">(${escHtml(bodyInfo.mode)})</span></h4><pre>${escHtml(bodyInfo.text || "(empty)")}</pre>`
    : "";

  const html = `<section class="card" id="ep-${escHtml(req.id)}" data-ep="${escHtml(req.id)}">
  <div class="card-head"><span class="badge m-${escHtml(method.toLowerCase())}">${escHtml(method)}</span><h3>${escHtml(req.name)}</h3>${statusPill}</div>
  <div class="url-bar"><code>${escHtml(cleanUrl)}</code></div>
  ${desc}
  <div class="meta-row"><strong>Auth:</strong> <span>${escHtml(maskAuth(req.auth, envVars, maskSecrets))}</span></div>
  ${renderKvTable("Path Parameters", req.pathParams ?? [], envVars, maskSecrets)}
  ${renderKvTable("Query Parameters", req.params, envVars, maskSecrets)}
  ${renderKvTable("Headers", req.headers, envVars, maskSecrets, true)}
  ${bodySection}
  ${examplesHtml}
  <details class="try-box"><summary>Try It Out</summary>
    <div class="try-grid">
      <label>URL<input class="try-url" value="${escHtml(cleanUrl)}" /></label>
      <label>Headers (JSON)<textarea class="try-headers" rows="3">${escHtml(JSON.stringify(headersObj, null, 2))}</textarea></label>
      ${method !== "GET" && method !== "HEAD" ? `<label>Request Body<textarea class="try-body" rows="4">${escHtml(bodyInfo.text)}</textarea></label>` : ""}
      <div class="try-actions"><button type="button" class="btn-run" data-run-id="${escHtml(req.id)}">Send Request</button><span class="try-meta"></span></div>
      <pre class="try-out" hidden></pre>
    </div>
  </details>
</section>`;

  return { html, runnerMeta: { id: req.id, method, url: cleanUrl, headers: headersObj, body: bodyInfo.text } };
}

const DOC_STYLES = `
:root{--bg:#0b1120;--panel:#111827;--card:#0f172a;--border:#1e293b;--fg:#e2e8f0;--muted:#94a3b8;--accent:#6366f1;--code:#020617}
[data-theme="light"]{--bg:#f8fafc;--panel:#ffffff;--card:#ffffff;--border:#e2e8f0;--fg:#0f172a;--muted:#64748b;--accent:#4f46e5;--code:#f1f5f9}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--fg);display:flex;min-height:100vh}
aside{width:280px;flex-shrink:0;background:var(--panel);border-right:1px solid var(--border);display:flex;flex-direction:column;position:sticky;top:0;height:100vh}
.brand{padding:16px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;gap:8px}
.brand h1{font-size:15px;margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.theme-btn{border:1px solid var(--border);background:var(--card);color:var(--fg);padding:4px 10px;border-radius:6px;cursor:pointer;font-size:12px}
.search-wrap{padding:10px 12px;border-bottom:1px solid var(--border)}
.search-wrap input{width:100%;padding:7px 10px;border-radius:6px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font-size:13px}
nav{overflow-y:auto;padding:8px;flex:1}
.folder-title{font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);padding:8px 8px 4px;font-weight:600}
.nav-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;text-decoration:none;color:var(--fg);font-size:13px}
.nav-item:hover{background:rgba(99,102,241,.14)}.nav-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
main{flex:1;padding:24px 32px;max-width:980px;width:100%;margin:0 auto}
.hero{margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid var(--border)}.hero p{color:var(--muted);margin:6px 0 0}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:18px;margin-bottom:18px}
.card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.card-head h3{margin:0;font-size:16px}
.url-bar{margin:10px 0;padding:8px 12px;border-radius:8px;background:var(--code);border:1px solid var(--border);overflow-x:auto;font-size:13px}
.desc{color:var(--muted);font-size:13px;line-height:1.5}.meta-row{font-size:13px;margin:8px 0;color:var(--muted)}
h4{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:14px 0 6px}
.kv{width:100%;border-collapse:collapse;font-size:13px}.kv th,.kv td{border:1px solid var(--border);padding:6px 10px;text-align:left}.kv th{background:var(--code);color:var(--muted)}
pre{background:var(--code);border:1px solid var(--border);border-radius:8px;padding:12px;overflow-x:auto;font-size:12px;line-height:1.5;margin:6px 0}
.badge{display:inline-block;padding:2px 7px;border-radius:5px;font-size:11px;font-weight:700;font-family:ui-monospace,monospace}
.m-get{background:rgba(16,185,129,.18);color:#34d399}.m-post{background:rgba(99,102,241,.22);color:#818cf8}
.m-put,.m-patch{background:rgba(245,158,11,.2);color:#fbbf24}.m-delete{background:rgba(244,63,94,.2);color:#fb7185}
.status-tag{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--border);color:var(--muted)}
.st-deprecated{color:#fb7185;border-color:rgba(244,63,94,.4)}.st-completed{color:#34d399;border-color:rgba(16,185,129,.4)}
.example,.try-box{margin-top:12px;border:1px solid var(--border);border-radius:8px;padding:8px 12px;background:rgba(99,102,241,.04)}
.example summary,.try-box summary{cursor:pointer;font-weight:600;font-size:13px}
.try-grid{display:flex;flex-direction:column;gap:10px;margin-top:10px}
.try-grid label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}
.try-grid input,.try-grid textarea{width:100%;padding:8px;border-radius:6px;border:1px solid var(--border);background:var(--code);color:var(--fg);font-family:ui-monospace,monospace;font-size:12px}
.try-actions{display:flex;align-items:center;gap:12px}
.btn-run{background:var(--accent);color:#fff;border:none;padding:7px 14px;border-radius:6px;cursor:pointer;font-weight:600;font-size:12px}
.try-meta{font-size:12px;color:var(--muted)}.code-pill{font-family:ui-monospace,monospace;font-size:11px;padding:1px 6px;border-radius:4px;background:var(--code)}
@media(max-width:760px){body{flex-direction:column}aside{width:100%;height:auto;position:static}}
`;

function buildRuntimeScript(runnerJson: string): string {
  return `<script>
(function(){
  var META = ${runnerJson};
  var root = document.documentElement;
  var themeBtn = document.getElementById("themeToggle");
  if (themeBtn) themeBtn.addEventListener("click", function(){
    var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
    root.setAttribute("data-theme", next);
    themeBtn.textContent = next === "light" ? "Dark" : "Light";
  });
  var search = document.getElementById("epSearch");
  if (search) search.addEventListener("input", function(){
    var q = search.value.trim().toLowerCase();
    document.querySelectorAll(".nav-item").forEach(function(el){
      var ok = !q || (el.getAttribute("data-search") || "").indexOf(q) >= 0;
      el.style.display = ok ? "flex" : "none";
    });
    document.querySelectorAll(".folder").forEach(function(f){
      var vis = f.querySelector(".nav-item:not([style*='display: none'])");
      f.style.display = (!q || vis) ? "block" : "none";
    });
  });
  document.querySelectorAll(".btn-run").forEach(function(btn){
    btn.addEventListener("click", async function(){
      var id = btn.getAttribute("data-run-id");
      var spec = META[id];
      var card = btn.closest(".card");
      if (!spec || !card) return;
      var urlEl = card.querySelector(".try-url");
      var hdrEl = card.querySelector(".try-headers");
      var bodyEl = card.querySelector(".try-body");
      var metaEl = card.querySelector(".try-meta");
      var outEl = card.querySelector(".try-out");
      var headers = {};
      try { headers = hdrEl && hdrEl.value.trim() ? JSON.parse(hdrEl.value) : {}; }
      catch (e) { metaEl.textContent = "Invalid headers JSON"; return; }
      metaEl.textContent = "Sending...";
      outEl.hidden = false;
      var t0 = performance.now();
      try {
        var init = { method: spec.method, headers: headers };
        if (bodyEl && spec.method !== "GET" && spec.method !== "HEAD") init.body = bodyEl.value;
        var res = await fetch(urlEl.value, init);
        var ms = Math.round(performance.now() - t0);
        var text = await res.text();
        var formatted = text;
        try { formatted = JSON.stringify(JSON.parse(text), null, 2); } catch (_) {}
        metaEl.textContent = res.status + " " + res.statusText + " · " + ms + " ms";
        outEl.textContent = formatted;
      } catch (err) {
        metaEl.textContent = "Request failed";
        outEl.textContent = String(err) + "\\n\\nNote: Browser Try-It requires CORS enabled on the target API.";
      }
    });
  });
})();
</script>`;
}

export function generateInteractiveHtmlDoc(
  collection: CollectionFile,
  envVars: EnvVariable[],
  maskSecrets = true
): string {
  const tree = buildRequestFolderTree(collection.requests);
  const sidebarHtml = renderSidebarTree(tree);
  const runnerMap: Record<string, { id: string; method: string; url: string; headers: Record<string, string>; body: string }> = {};
  const cardsHtml = collection.requests.map((req) => {
    const rendered = renderEndpointCard(req, envVars, maskSecrets);
    runnerMap[req.id] = rendered.runnerMeta;
    return rendered.html;
  }).join("\n");

  const desc = collection.description?.trim()
    ? `<p>${escHtml(sanitizeText(collection.description, envVars, maskSecrets))}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escHtml(collection.name)} — API Documentation</title>
<style>${DOC_STYLES}</style>
</head>
<body>
<aside>
  <div class="brand"><h1 title="${escHtml(collection.name)}">${escHtml(collection.name)}</h1><button type="button" id="themeToggle" class="theme-btn">Light</button></div>
  <div class="search-wrap"><input id="epSearch" type="search" placeholder="Filter endpoints..." aria-label="Filter endpoints" /></div>
  <nav>${sidebarHtml || '<div class="folder-title">No endpoints</div>'}</nav>
</aside>
<main>
  <header class="hero"><h2>${escHtml(collection.name)}</h2>${desc}<p class="muted">${collection.requests.length} endpoints · Generated by ApiForge</p></header>
  ${cardsHtml || '<p class="muted">This collection has no endpoints yet.</p>'}
</main>
${buildRuntimeScript(safeJsonForScript(runnerMap))}
</body>
</html>`;
}
