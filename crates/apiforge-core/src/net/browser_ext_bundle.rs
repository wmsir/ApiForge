use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::ApiForgeError;

const DEFAULT_COMPANION_PORT: u16 = 18988;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserExtExportRequest {
    pub output_dir: String,
    #[serde(default = "default_port")]
    pub companion_port: u16,
    #[serde(default)]
    pub companion_pin: String,
}

fn default_port() -> u16 {
    DEFAULT_COMPANION_PORT
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserExtExportResult {
    pub ok: bool,
    pub output_dir: String,
    pub files: Vec<String>,
    pub summary: String,
}

fn validate_output_dir(raw: &str) -> Result<PathBuf, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(ApiForgeError::InvalidInput("outputDir is required".into()));
    }
    if trimmed.contains('\0') || trimmed.contains('\r') || trimmed.contains('\n') {
        return Err(ApiForgeError::InvalidInput("outputDir contains disallowed control characters".into()));
    }
    let path = Path::new(trimmed);
    for comp in path.components() {
        if matches!(comp, Component::ParentDir) {
            return Err(ApiForgeError::InvalidInput("outputDir must not contain path traversal ('..')".into()));
        }
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return Err(ApiForgeError::InvalidInput("outputDir must not contain path traversal ('..')".into()));
    }
    Ok(path.to_path_buf())
}

fn sanitize_pin(raw: &str) -> Result<String, ApiForgeError> {
    let trimmed = raw.trim();
    if trimmed.len() > 32 {
        return Err(ApiForgeError::InvalidInput("companionPin exceeds 32 characters".into()));
    }
    if !trimmed.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return Err(ApiForgeError::InvalidInput("companionPin contains disallowed characters".into()));
    }
    Ok(trimmed.to_string())
}

fn render_manifest_json() -> String {
    r#"{
  "manifest_version": 3,
  "name": "ApiForge Browser Companion",
  "version": "0.8.0",
  "description": "Sync active-tab cookies and page requests to ApiForge Companion and toggle local browser capture proxy.",
  "permissions": [
    "cookies",
    "activeTab",
    "tabs",
    "proxy",
    "storage"
  ],
  "host_permissions": [
    "<all_urls>",
    "http://127.0.0.1/*",
    "http://localhost/*"
  ],
  "action": {
    "default_popup": "popup.html",
    "default_title": "ApiForge Browser Companion"
  },
  "background": {
    "service_worker": "background.js"
  }
}
"#
    .to_string()
}

fn render_popup_html(port: u16, pin: &str) -> String {
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>ApiForge Companion</title>
  <style>
    :root {{ --bg:#0b1120; --panel:#111a2e; --bd:#1e293b; --tx:#e2e8f0; --mut:#94a3b8; --pri:#6366f1; --ok:#10b981; }}
    * {{ box-sizing:border-box; }}
    body {{ margin:0; padding:12px; width:320px; background:var(--bg); color:var(--tx); font:13px/1.45 system-ui,-apple-system,sans-serif; }}
    h1 {{ margin:0 0 8px; font-size:15px; display:flex; align-items:center; justify-content:space-between; }}
    .card {{ background:var(--panel); border:1px solid var(--bd); border-radius:10px; padding:10px; margin-bottom:10px; }}
    label {{ display:block; font-size:11px; color:var(--mut); margin-bottom:4px; }}
    input {{ width:100%; padding:6px 8px; border-radius:6px; border:1px solid var(--bd); background:#090f1d; color:var(--tx); margin-bottom:8px; }}
    .row {{ display:grid; grid-template-columns:1fr 1fr; gap:8px; }}
    button {{ width:100%; padding:8px 10px; border-radius:8px; border:1px solid var(--bd); background:#1e293b; color:var(--tx); font-weight:600; cursor:pointer; margin-top:6px; }}
    button.pri {{ background:var(--pri); border-color:var(--pri); color:#fff; }}
    .pill {{ font-size:11px; padding:2px 8px; border-radius:999px; background:#1e293b; color:var(--mut); }}
    .pill.on {{ background:#064e3b; color:#6ee7b7; }}
    #status {{ font-size:12px; color:var(--mut); white-space:pre-wrap; word-break:break-word; min-height:36px; }}
  </style>
</head>
<body>
  <h1>ApiForge Companion <span id="proxyPill" class="pill">Proxy OFF</span></h1>
  <div class="card">
    <div class="row">
      <div><label for="port">Companion Port</label><input id="port" type="number" value="{port}" /></div>
      <div><label for="pin">Pairing PIN</label><input id="pin" type="text" value="{pin}" placeholder="6-digit PIN" /></div>
    </div>
    <label for="proxyPort">Capture Proxy Port</label>
    <input id="proxyPort" type="number" value="8899" />
    <button id="pingBtn" type="button">Ping Companion</button>
    <button id="syncCookiesBtn" class="pri" type="button">Sync Active-Tab Cookies</button>
    <button id="toggleProxyBtn" type="button">Toggle Browser Proxy</button>
  </div>
  <div class="card"><div id="status">Ready. Configure port and PIN to sync with ApiForge.</div></div>
  <script src="popup.js"></script>
</body>
</html>
"#
    )
}

fn render_popup_js(port: u16, pin: &str) -> String {
    let pin_json = serde_json::to_string(pin).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"const DEFAULTS = {{ companionPort: {port}, companionPin: {pin_json}, proxyPort: 8899, proxyEnabled: false }};
const $ = (id) => document.getElementById(id);
const setStatus = (msg) => {{ $('status').textContent = msg; }};
const setProxyBadge = (on) => {{
  const el = $('proxyPill');
  el.textContent = on ? 'Proxy ON' : 'Proxy OFF';
  el.className = on ? 'pill on' : 'pill';
}};

async function loadConfig() {{
  const stored = await chrome.storage.local.get(DEFAULTS);
  $('port').value = stored.companionPort || DEFAULTS.companionPort;
  $('pin').value = stored.companionPin || DEFAULTS.companionPin;
  $('proxyPort').value = stored.proxyPort || DEFAULTS.proxyPort;
  setProxyBadge(Boolean(stored.proxyEnabled));
  return stored;
}}

async function saveConfig() {{
  const cfg = {{
    companionPort: Number($('port').value) || DEFAULTS.companionPort,
    companionPin: String($('pin').value || '').trim(),
    proxyPort: Number($('proxyPort').value) || 8899,
  }};
  await chrome.storage.local.set(cfg);
  return cfg;
}}

$('pingBtn').addEventListener('click', async () => {{
  const cfg = await saveConfig();
  setStatus('Pinging http://127.0.0.1:' + cfg.companionPort + ' ...');
  try {{
    const res = await fetch(`http://127.0.0.1:${{cfg.companionPort}}/api/companion/ping`);
    const data = await res.json();
    setStatus(data.ok ? `Connected to ${{data.deviceName || 'ApiForge'}} (peers: ${{data.peerCount || 0}})` : 'Ping rejected');
  }} catch (err) {{
    setStatus('Connection failed: ' + err.message);
  }}
}});

$('syncCookiesBtn').addEventListener('click', async () => {{
  const cfg = await saveConfig();
  setStatus('Reading active tab cookies...');
  try {{
    const [tab] = await chrome.tabs.query({{ active: true, currentWindow: true }});
    if (!tab || !tab.url || !/^https?:\/\//i.test(tab.url)) {{
      setStatus('Active tab is not an HTTP/HTTPS page.');
      return;
    }}
    const cookies = await chrome.cookies.getAll({{ url: tab.url }});
    const cookieHeader = cookies.map((c) => `${{c.name}}=${{c.value}}`).join('; ');
    const parsedUrl = new URL(tab.url);
    const entry = {{
      id: 'ext-' + Date.now().toString(36),
      timestampMs: Date.now(),
      method: 'GET',
      url: tab.url,
      status: 200,
      durationMs: 0,
      requestHeaders: cookieHeader ? [{{ key: 'Cookie', value: cookieHeader, enabled: true }}] : [],
      responseHeaders: [],
      requestBodyPreview: '',
      responseBodyPreview: JSON.stringify({{ source: 'browser-extension', cookieCount: cookies.length, cookies }}),
      sizeBytes: cookieHeader.length,
      protocol: parsedUrl.protocol.replace(':', ''),
      host: parsedUrl.host,
      contentType: 'application/json',
      tags: ['browser-extension', 'cookies'],
      processName: 'browser-extension',
      wsFrames: [],
    }};
    const res = await fetch(`http://127.0.0.1:${{cfg.companionPort}}/api/companion/traffic`, {{
      method: 'POST',
      headers: {{ 'Content-Type': 'application/json', 'X-Companion-Pin': cfg.companionPin, 'X-Device-Id': 'browser-ext' }},
      body: JSON.stringify(entry),
    }});
    const out = await res.json();
    if (!res.ok || !out.ok) {{
      setStatus('Sync failed: ' + (out.error || res.status));
      return;
    }}
    setStatus(`Synced ${{cookies.length}} cookie(s) from ${{parsedUrl.host}} to ApiForge Companion.`);
  }} catch (err) {{
    setStatus('Sync error: ' + err.message);
  }}
}});

$('toggleProxyBtn').addEventListener('click', async () => {{
  const cfg = await saveConfig();
  const cur = await chrome.storage.local.get({{ proxyEnabled: false }});
  const next = !Boolean(cur.proxyEnabled);
  const resp = await chrome.runtime.sendMessage({{ type: 'SET_PROXY', enabled: next, host: '127.0.0.1', port: cfg.proxyPort }});
  setProxyBadge(Boolean(resp && resp.enabled));
  setStatus(resp && resp.enabled ? `Browser proxy routed to 127.0.0.1:${{cfg.proxyPort}}` : 'Browser proxy restored to system settings.');
}});

loadConfig();
"#
    )
}

fn render_background_js() -> String {
    r#"chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'SET_PROXY') {
    const enabled = Boolean(msg.enabled);
    const host = String(msg.host || '127.0.0.1');
    const port = Number(msg.port) || 8899;
    const config = enabled
      ? {
          mode: 'fixed_servers',
          rules: {
            singleProxy: { scheme: 'http', host, port },
            bypassList: ['127.0.0.1', 'localhost', '<local>'],
          },
        }
      : { mode: 'system' };
    chrome.proxy.settings.set({ value: config, scope: 'regular' }, async () => {
      await chrome.storage.local.set({ proxyEnabled: enabled, proxyPort: port });
      sendResponse({ ok: true, enabled, host, port });
    });
    return true;
  }
  if (msg.type === 'GET_COOKIES' && typeof msg.url === 'string') {
    chrome.cookies.getAll({ url: msg.url }, (cookies) => {
      sendResponse({ ok: true, cookies: cookies || [] });
    });
    return true;
  }
  return false;
});
"#
    .to_string()
}

fn render_readme_txt(port: u16, pin: &str) -> String {
    let pin_note = if pin.is_empty() {
        "Enter the 6-digit Pairing PIN shown in ApiForge LAN Companion."
    } else {
        "Pre-configured with your current ApiForge LAN Companion Pairing PIN."
    };
    format!(
        "ApiForge Browser Companion Extension (Manifest V3)\n\
         ===================================================\n\n\
         Quick Load-Unpacked Installation (Chrome / Edge):\n\
         1. Open chrome://extensions (or edge://extensions) in your browser.\n\
         2. Enable \"Developer mode\" in the top-right corner.\n\
         3. Click \"Load unpacked\" and select this folder.\n\
         4. Pin \"ApiForge Browser Companion\" in the browser toolbar.\n\n\
         Connection Settings:\n\
         - Companion Endpoint: http://127.0.0.1:{port}/api/companion\n\
         - Pairing PIN: {pin_note}\n\n\
         Capabilities:\n\
         - Read active-tab cookies and push them directly to ApiForge Companion.\n\
         - Toggle local browser capture proxy routing with one click.\n"
    )
}

/// Exports a ready-to-load Chrome/Edge Manifest V3 browser companion extension bundle.
pub fn export_browser_extension_bundle(
    req: BrowserExtExportRequest,
) -> Result<BrowserExtExportResult, ApiForgeError> {
    let out_dir = validate_output_dir(&req.output_dir)?;
    let port = if req.companion_port == 0 { DEFAULT_COMPANION_PORT } else { req.companion_port };
    let pin = sanitize_pin(&req.companion_pin)?;

    std::fs::create_dir_all(&out_dir)?;

    let entries: [(&str, String); 5] = [
        ("manifest.json", render_manifest_json()),
        ("popup.html", render_popup_html(port, &pin)),
        ("popup.js", render_popup_js(port, &pin)),
        ("background.js", render_background_js()),
        ("README.txt", render_readme_txt(port, &pin)),
    ];

    let mut files = Vec::with_capacity(entries.len());
    for (name, content) in &entries {
        std::fs::write(out_dir.join(name), content.as_bytes())?;
        files.push((*name).to_string());
    }

    let dir_str = out_dir.to_string_lossy().into_owned();
    let summary = format!("Exported {} extension files to {dir_str} (Companion port {port})", files.len());
    Ok(BrowserExtExportResult { ok: true, output_dir: dir_str, files, summary })
}

#[cfg(test)]
#[path = "browser_ext_bundle_tests.rs"]
mod tests;
