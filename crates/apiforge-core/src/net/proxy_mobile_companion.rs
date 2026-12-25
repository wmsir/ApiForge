use serde::{Deserialize, Serialize};

use crate::models::ProxyTrafficEntry;

const MAX_MOBILE_ENTRIES: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SslPinningGuide {
    pub host: String,
    pub summary: String,
    pub android_xml: String,
    pub ios_hint: String,
    pub frida_snippet: String,
    pub exclude_pattern: String,
}

fn escape_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn normalize_host(raw: &str) -> String {
    let trimmed = raw.trim();
    let no_scheme = trimmed.strip_prefix("https://").or_else(|| trimmed.strip_prefix("http://")).unwrap_or(trimmed);
    let authority = no_scheme.split(['/', '?', '#']).next().unwrap_or("");
    let host_only = authority.strip_prefix('[').map_or_else(
        || authority.split(':').next().unwrap_or(""),
        |rest| rest.split(']').next().unwrap_or(""),
    );
    let clean: String = host_only
        .trim().trim_end_matches('.').to_ascii_lowercase()
        .chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '*' | ':')).collect();
    if clean.is_empty() { "api.example.com".to_string() } else { clean }
}

/// Renders a standalone, offline-ready mobile Companion Capture Web App HTML page.
pub fn render_mobile_companion_html(lan_ip: &str, proxy_port: u16) -> String {
    let raw_ip = lan_ip.trim();
    let host = escape_html(if raw_ip.is_empty() { "127.0.0.1" } else { raw_ip });
    let port = if proxy_port == 0 { 8899 } else { proxy_port };
    let pac_url = format!("http://{host}:{port}/proxy.pac");

    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<title>ApiForge Mobile Companion</title>
<style>
:root{{--bg:#0b1120;--card:#111a2e;--bd:#1f2d4d;--tx:#e2e8f0;--mut:#94a3b8;--pri:#6366f1}}
*{{box-sizing:border-box}}body{{margin:0;padding:16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--tx)}}
.wrap{{max-width:720px;margin:0 auto;display:grid;gap:12px}}.card{{background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:14px}}
h1{{margin:0 0 4px;font-size:18px}}h2{{margin:0 0 8px;font-size:14px;color:#cbd5e1}}.mut{{color:var(--mut);font-size:12px}}
.row{{display:flex;flex-wrap:wrap;gap:8px;align-items:center}}.btn{{display:inline-flex;align-items:center;justify-content:center;padding:9px 13px;border-radius:10px;border:1px solid var(--bd);background:#1e293b;color:var(--tx);text-decoration:none;font-weight:600;font-size:13px;cursor:pointer}}
.btn.pri{{background:var(--pri);border-color:var(--pri);color:#fff}}.code{{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:#090f1d;border:1px solid var(--bd);border-radius:8px;padding:8px 10px;word-break:break-all;color:#a5b4fc}}
.grid{{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}}.os{{background:#0d1526;border:1px solid var(--bd);border-radius:10px;padding:10px}}
.os b{{display:block;margin-bottom:4px;font-size:13px}}.os ol{{margin:0;padding-left:16px;font-size:12px;color:var(--mut)}}
.pill{{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700}}.ok{{background:#064e3b;color:#6ee7b7}}.warn{{background:#78350f;color:#fde68a}}.err{{background:#881337;color:#fda4af}}
.list{{display:grid;gap:6px;max-height:360px;overflow:auto}}.item{{display:grid;grid-template-columns:auto auto 1fr auto;gap:8px;align-items:center;background:#0d1526;border:1px solid var(--bd);border-radius:8px;padding:7px 9px;font-size:12px}}
.url{{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}.meth{{font-weight:700;color:#818cf8}}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>ApiForge Mobile Companion</h1>
    <div class="mut">Proxy Endpoint: <strong>{host}:{port}</strong> &middot; Local LAN Capture</div>
    <div class="row" style="margin-top:12px">
      <a class="btn pri" href="/apiforge-ca.crt" download="ApiForge-Root-CA.crt">Install Root CA (.crt)</a>
      <a class="btn" href="/proxy.pac">Auto-PAC Script</a>
      <button class="btn" id="copyPac" type="button">Copy PAC URL</button>
      <button class="btn" id="pingBtn" type="button">MITM Ping Test</button>
    </div>
    <div class="code" id="pacUrl" style="margin-top:10px">{pac_url}</div>
    <div id="pingOut" class="mut" style="margin-top:8px">Tap &ldquo;MITM Ping Test&rdquo; to verify proxy reachability.</div>
  </div>
  <div class="card">
    <h2>Device Setup Guides</h2>
    <div class="grid">
      <div class="os"><b>iOS / iPadOS</b><ol><li>Wi-Fi &rarr; HTTP Proxy &rarr; Manual <code>{host}:{port}</code> (or Auto PAC).</li><li>Download Root CA above &rarr; Settings &rarr; Profile Downloaded.</li><li>Enable Full Trust in Settings &rarr; General &rarr; About &rarr; Certificate Trust Settings.</li></ol></div>
      <div class="os"><b>Android</b><ol><li>Wi-Fi &rarr; Proxy &rarr; Manual <code>{host}:{port}</code> (or PAC URL).</li><li>Download Root CA above.</li><li>Settings &rarr; Security &rarr; Encryption &amp; Credentials &rarr; Install a certificate &rarr; CA certificate.</li></ol></div>
      <div class="os"><b>HarmonyOS</b><ol><li>WLAN &rarr; Proxy &rarr; Manual <code>{host}:{port}</code> (or PAC URL).</li><li>Download Root CA above.</li><li>Settings &rarr; Privacy &amp; Security &rarr; Credentials &rarr; Install from storage.</li></ol></div>
    </div>
  </div>
  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <h2 style="margin:0">Live Mobile Traffic</h2>
      <div class="row"><button class="btn" id="togglePoll" type="button">Pause</button><button class="btn" id="refreshBtn" type="button">Refresh</button></div>
    </div>
    <div id="feed" class="list"><div class="mut">Waiting for captured requests...</div></div>
  </div>
</div>
<script>
(function(){{
  var polling=true,feed=document.getElementById('feed'),pingOut=document.getElementById('pingOut');
  document.getElementById('copyPac').onclick=function(){{var u=document.getElementById('pacUrl').textContent||'';if(navigator.clipboard)navigator.clipboard.writeText(u);pingOut.textContent='Copied PAC URL: '+u;}};
  document.getElementById('pingBtn').onclick=function(){{var t0=Date.now();pingOut.textContent='Testing proxy connectivity...';fetch('/mobile/api/ping',{{cache:'no-store'}}).then(function(r){{return r.text().then(function(t){{pingOut.textContent='Ping HTTP '+r.status+' ('+(Date.now()-t0)+' ms): '+(t||'OK').slice(0,120);}});}}).catch(function(e){{pingOut.textContent='Ping failed: '+e;}});}};
  document.getElementById('togglePoll').onclick=function(){{polling=!polling;this.textContent=polling?'Pause':'Resume';}};
  function loadEntries(){{
    fetch('/mobile/api/entries',{{cache:'no-store'}}).then(function(r){{return r.json();}}).then(function(rows){{
      if(!Array.isArray(rows)||!rows.length){{feed.textContent='No traffic captured yet.';return;}}
      feed.textContent='';
      rows.forEach(function(e){{
        var row=document.createElement('div');row.className='item';
        var m=document.createElement('span');m.className='meth';m.textContent=e.method||'GET';
        var st=Number(e.status||0),s=document.createElement('span');s.className='pill '+(st>=400?'err':st>=300?'warn':'ok');s.textContent=String(st||'-');
        var u=document.createElement('span');u.className='url';u.textContent=e.url||e.host||'/';
        var d=document.createElement('span');d.className='mut';d.textContent=(e.durationMs||0)+'ms';
        row.append(m,s,u,d);feed.appendChild(row);
      }});
    }}).catch(function(){{}});
  }}
  document.getElementById('refreshBtn').onclick=loadEntries; loadEntries();
  setInterval(function(){{if(polling)loadEntries();}},3000);
}})();
</script>
</body>
</html>"#
    )
}

/// Serializes the last 40 traffic entries cleanly as JSON.
pub fn render_mobile_entries_json(entries: &[ProxyTrafficEntry]) -> String {
    let slice = if entries.len() <= MAX_MOBILE_ENTRIES {
        entries
    } else if entries.first().zip(entries.last()).is_some_and(|(a, b)| a.timestamp_ms >= b.timestamp_ms) {
        &entries[..MAX_MOBILE_ENTRIES]
    } else {
        &entries[entries.len() - MAX_MOBILE_ENTRIES..]
    };
    serde_json::to_string(slice).unwrap_or_else(|_| "[]".to_string())
}

/// Builds an actionable SSL/TLS pinning diagnostic and local QA mitigation guide for a host.
pub fn build_ssl_pinning_guide(host: &str) -> SslPinningGuide {
    let clean_host = normalize_host(host);
    let xml_domain = clean_host.trim_start_matches("*.");
    let summary = format!(
        "TLS handshakes to {clean_host} may fail under MITM when the app pins certificates or ignores user CAs. \
         Enable user CA trust in debug builds for your own apps, or add {clean_host} to MITM Exclude Hosts."
    );
    let android_xml = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<network-security-config>\n  <debug-overrides>\n    <trust-anchors>\n      <certificates src=\"system\" />\n      <certificates src=\"user\" />\n    </trust-anchors>\n  </debug-overrides>\n  <domain-config>\n    <domain includeSubdomains=\"true\">{xml_domain}</domain>\n    <trust-anchors>\n      <certificates src=\"system\" />\n      <certificates src=\"user\" />\n    </trust-anchors>\n  </domain-config>\n</network-security-config>"
    );
    let ios_hint = format!(
        "1. Install ApiForge Root CA via /apiforge-ca.crt and enable Full Trust in Settings -> General -> About -> Certificate Trust Settings.\n\
         2. For your own iOS app targeting {clean_host}, disable custom URLSessionDelegate pinning inside #if DEBUG builds.\n\
         3. For third-party pinned hosts, add {clean_host} to MITM Exclude Hosts for transparent passthrough."
    );
    let frida_snippet = format!(
        "// Authorized local QA / debug build instrumentation for {clean_host}\n\
         Java.perform(function () {{\n  try {{\n    var Pinner = Java.use('okhttp3.CertificatePinner');\n    Pinner.check.overload('java.lang.String', 'java.util.List').implementation = function (h, certs) {{\n      if (h === '{xml_domain}' || h.endsWith('.{xml_domain}')) {{\n        console.log('[ApiForge QA] Skipping debug pin check for ' + h);\n        return;\n      }}\n      return this.check(h, certs);\n    }};\n  }} catch (e) {{ console.log('[ApiForge QA] OkHttp hook inactive: ' + e); }}\n}});"
    );
    SslPinningGuide { host: clean_host.clone(), summary, android_xml, ios_hint, frida_snippet, exclude_pattern: clean_host }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_entry(idx: u64) -> ProxyTrafficEntry {
        ProxyTrafficEntry {
            id: format!("id-{idx}"), timestamp_ms: 1_700_000_000_000 + idx, method: "GET".into(),
            url: format!("https://api.example.com/v1/items/{idx}"), status: 200, duration_ms: 12 + idx,
            request_headers: vec![], response_headers: vec![], request_body_preview: String::new(),
            response_body_preview: "{}".into(), size_bytes: 2, protocol: "https-mitm".into(),
            host: "api.example.com".into(), content_type: "application/json".into(),
            tags: vec![], process_name: "mobile".into(), ws_frames: vec![],
        }
    }

    #[test]
    fn renders_mobile_companion_entries_and_pinning_guide() {
        let html = render_mobile_companion_html("192.168.1.25", 8899);
        assert!(html.contains("/apiforge-ca.crt") && html.contains("/proxy.pac") && html.contains("/mobile/api/entries") && html.contains("/mobile/api/ping"));
        assert!(html.contains("192.168.1.25:8899") && html.contains("iOS") && html.contains("Android") && html.contains("HarmonyOS"));
        let escaped = render_mobile_companion_html("<script>alert(1)</script>", 0);
        assert!(!escaped.contains("<script>alert(1)</script>") && escaped.contains(":8899"));

        let entries: Vec<ProxyTrafficEntry> = (0..55).map(sample_entry).collect();
        let parsed: Vec<ProxyTrafficEntry> = serde_json::from_str(&render_mobile_entries_json(&entries)).unwrap();
        assert_eq!((parsed.len(), parsed[0].id.as_str(), parsed[39].id.as_str()), (40, "id-15", "id-54"));
        let rev: Vec<ProxyTrafficEntry> = (0..55).rev().map(sample_entry).collect();
        let rev_parsed: Vec<ProxyTrafficEntry> = serde_json::from_str(&render_mobile_entries_json(&rev)).unwrap();
        assert_eq!((rev_parsed.len(), rev_parsed[0].id.as_str()), (40, "id-54"));

        let guide = build_ssl_pinning_guide("https://API.Bank.Example.com:443/v1/login");
        assert_eq!((guide.host.as_str(), guide.exclude_pattern.as_str()), ("api.bank.example.com", "api.bank.example.com"));
        assert!(guide.android_xml.contains("<network-security-config>") && guide.android_xml.contains("api.bank.example.com"));
        assert!(guide.ios_hint.contains("Certificate Trust Settings") && guide.frida_snippet.contains("okhttp3.CertificatePinner"));
        assert_eq!(build_ssl_pinning_guide("   ").host, "api.example.com");
    }
}
