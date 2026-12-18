# Changelog

All notable changes to **ApiForge (棱镜接口)** will be documented in this file.

## [0.2.0] - 2026-12-18

### Added
- **8-Language Client Code Snippet Generator**: One-click code generation modal (`</>`) in HTTP Workbench supporting Bash cURL, PowerShell `Invoke-RestMethod`, JavaScript `fetch`, TypeScript `axios`, Python `requests`, Go `net/http`, Rust `reqwest`, and Java 11+ `HttpClient`, with a default-ON **Mask Secrets** toggle preserving `{{secret_var}}` placeholders or `<REDACTED>`.
- **Dynamic Built-in Variables Engine**: Synchronized Rust + TypeScript support for `{{$uuid}}`, `{{$guid}}`, `{{$timestamp}}`, `{{$timestampMs}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`, `{{$randomString}}`, `{{$randomHex}}`, and `{{$randomEmail}}`, freshly resolved on every HTTP send, benchmark iteration, and collection runner step, plus a compact `{{$}}` quick-insert popover.
- **Chained Response Extractors & Automated Collection Runner**: Added backward-compatible `extractors` (`JSONPath`, `Header`, `Regex`) on requests with 1-click/auto-apply to active environment, plus a dedicated **Runner (集合巡检)** workbench with sequential execution, chained run-scoped variables, delay/stop-on-failure/cancel controls, and CI-ready **Markdown** & **JUnit XML** reports.
- **Response JSONPath Live Query & Two-Response Diff**: Inline JSONPath filter bar (`$.data.items[*].id`, `$..key`, `['key']`) with live match counts and `+ Extract Var` shortcut, plus **Pin Baseline** and line-level LCS **Diff** comparison across environments.
- **Bidirectional Collection Spec Exporter**: Export any YAML collection to structured **Markdown Docs**, **Postman v2.1 JSON**, or **OpenAPI 3.0.3 YAML** (with inferred JSON schemas and strict sensitive header/secret redaction) with preview, copy, and save-to-file support.

## [0.1.1] - 2026-12-17

### Added
- **Transparent HTTPS `CONNECT` Tunneling**: Local capture proxy now validates `host:port`, opens upstream TCP connections with a 10s timeout, replies `200 Connection Established`, relays traffic bidirectionally, and logs tunnel duration & transferred bytes.
- **Proxy Host Exclusion / Bypass List (`proxyExcludeHosts`)**: Configurable exact and wildcard (`*.domain`) host bypass list (defaults to `fwpt.cn`, `*.local`) editable in Settings; excluded hosts are forwarded/tunneled cleanly without polluting capture logs.
- **In-App Signed Auto-Updater**: Added `src/utils/updater.ts` and a Settings update checker with download progress bar and automatic relaunch via `@tauri-apps/plugin-updater` and `@tauri-apps/plugin-process`.
- **Mock Server Auto-CORS Preflight**: Automatically serves `204 No Content` with permissive CORS headers for `OPTIONS` preflight requests (unless an explicit `OPTIONS` rule matches the path) and injects `Access-Control-Allow-Origin: *` on matched responses unless already specified.

### Fixed & Hardened
- **HTTP Capture Proxy Safety**: Added `Transfer-Encoding: chunked` request body decoding, strict `413 Payload Too Large` rejection for bodies exceeding 4 MiB (instead of silent truncation), and CRLF (`\r`/`\n`) header sanitization on the wire to prevent header injection / response splitting.
- **Mock Server Safety**: Replaced string-interpolated 404 JSON with `serde_json::json!` (safe for special characters in paths) and sanitized `\r`/`\n` in custom mock header keys and values.
- **Dynamic User-Agent**: Replaced hardcoded `0.1.0` User-Agent strings in HTTP and SSE clients with `env!("CARGO_PKG_VERSION")`.
- **Clippy & CI**: Resolved all `cargo clippy --all-targets -- -D warnings` lints across assertions, benchmark, cURL parser, and YAML store, and streamlined `.github/workflows/ci.yml` to Linux Ubuntu 22.04 + Windows x64.

## [0.1.0] - 2026-12-17

### Added
- Initial v0.1.0 desktop release of **ApiForge (`cn.fwpt.apiforge`)** built with Tauri v2, pure-Rustls networking, and React 19 + Tailwind CSS v4.
- Git-friendly local YAML workspace collections & multi-environment (`Dev / Staging / Prod`) `{{variable}}` interpolation with secret redaction and OS Recycle Bin deletion (`trash`).
- cURL parser/exporter plus Postman v2.1 & OpenAPI 3.0 spec importers.
- Real async HTTP & GraphQL execution engine with response telemetry, header redaction, and 5 built-in assertion operators (`status_equals`, `duration_lt`, `body_contains`, `header_exists`, `json_field_equals`).
- Real WebSocket (`tokio-tungstenite`) and SSE (`text/event-stream`) live streaming workbench with `@tanstack/react-virtual` frame log.
- Pro Local HTTP Capture Proxy (`127.0.0.1:<port>`) with ring buffer, sensitive header redaction, inspector, and one-click Replay to HTTP.
- Pro Local Mock HTTP Server with route matching, latency simulation, custom headers, and live hit counters.
- Pro Multi-Threaded Load Benchmark Engine (concurrency 1–64, up to 2000 requests, live cancellation, exact QPS & P50/P95/P99 latency metrics + status histogram).
- Offline Ed25519 license verification (`AF1-` / `APIFORGE-LICENSE-V1`) and vendor CLI tool (`scripts/license-tool.mjs`).
- Cobalt-Indigo precision 3-theme system (`light` / `eyecare` / `dark`), bilingual i18n (`zh-CN` / `en`), automated guardrails, and GitHub Actions CI/Release pipelines.
