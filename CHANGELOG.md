# Changelog

All notable changes to **ApiForge (棱镜接口)** will be documented in this file.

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
