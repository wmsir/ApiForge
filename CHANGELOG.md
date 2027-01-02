# Changelog

All notable changes to **ApiForge (棱镜接口)** will be documented in this file.

## [1.0.0] - 2027-01-02

### Added
- **Live Proxy Map Local & Map Remote**: Map matching proxy requests directly to local files or static directories (with automatic MIME detection, index fallback, traversal protection, and status/header overrides) or rewrite scheme, host, port, path prefix, and query strings to remote targets live inside the capture pipeline; includes a dedicated visual Map Local/Remote manager with live URL match tester and one-click right-click creation from captured traffic rows.
- **SSL/TLS Certificate Chain Inspector**: Real read-only TLS handshake prober displaying negotiated TLS version, cipher suite, ALPN, handshake latency, and full certificate chain details (Subject, Issuer, SAN domains/IPs, validity window, expiry countdown warnings, serial number, signature algorithm, and copyable SHA-256 fingerprints) accessible directly from HTTPS responses and the Command Palette.
- **Global Find & Replace (`Ctrl/⌘+Shift+F`)**: Search and selectively batch-replace across all workspace collections covering URLs, Headers, Query Params, Body, Pre/Post Scripts, and Assertions with case sensitivity, regular expressions, scope filters, inline preview snippets, and click-to-jump navigation.
- **Tab Session Persistence, Pin Tabs & Reopen Closed Tabs (`Ctrl/⌘+Shift+T`)**: Automatically preserves open tabs, order, and pin locks across restarts; pinned tabs are protected from bulk close actions, and closed tabs can be restored instantly via keyboard shortcut or tab bar button.
- **Proxy Color Highlight Rules, Traffic Notes & Saved Filter Presets**: Auto-color captured traffic rows by URL, method, status range, or latency threshold; save and toggle reusable filter presets (Errors 4xx/5xx, Slow >500ms, JSON APIs, Large >100KB, plus custom presets); attach per-entry troubleshooting notes.
- **Bruno `.bru` Bidirectional Import & Export**: Full parser and exporter for Bruno `.bru` single files and multi-file collection bundles with folder hierarchy, auth, scripts, assertions, and secret masking.
- **Response Visualizer (`pm.visualizer.set`) & Size/Compression Breakdown**: Sandboxed response visualizer supporting `pm.visualizer.set(template, data)` from post-response scripts alongside built-in Auto JSON Table, Key-Value Cards, and Custom Template views; clickable response size breakdown popover displaying Headers vs Body bytes, Content-Encoding algorithm, and estimated compression savings.
- **Folder-Level Inheritance & Binary File Upload Body**: Configure shared Auth, Headers, and Pre/Post Scripts per sidebar folder with automatic `Collection -> Parent Folder -> Child Folder -> Request` cascading merge during execution; added dedicated Binary File body upload mode with automatic MIME detection.

## [0.9.0] - 2027-01-02

### Added
- **Pro Code Editor & Response Field Context Menu**: Upgraded JSON, Raw, JavaScript, and GraphQL editors with live syntax highlighting, line numbers, `Ctrl+F` in-editor find, bracket matching, auto-indent, inline JSON error gutter markers, and `{{variable}}` / `pm.*` IntelliSense; added right-click JSON tree field menu for one-click Set Env Var, Add Assertion, Add Extractor, and Copy JSONPath/Value.
- **Drag-and-Drop Tabs & Collection Tree Reordering**: Smooth drag-and-drop reordering for open request tabs and collection requests, plus drag-to-folder and drag-to-root moving across the sidebar tree.
- **Live DNS Spoofing / Hosts Override & Transparent Route Guard**: Built-in per-host and wildcard (`*.example.com`) DNS/port override rules that take effect live across HTTP and HTTPS proxy connections with `/etc/hosts` import/export and resolution tester; one-click OS transparent route automation with dry-run command preview and guaranteed automatic rollback on exit.
- **Capture gRPC / Protobuf Auto-Decode, Traffic Context Menu & Auto-Cookie Sync**: Decode captured length-prefixed gRPC frames (plain, gzip, or deflate) with optional `.proto` schema field mapping directly inside Proxy Inspect; rich 12-action right-click context menu on proxy rows (Compose & Replay, Repeat Advanced, Focus Host, Pin for Diff, Copy URL/cURL/Body, Save to Collection/Mock, Sync Cookies, Create Rewrite/Block Rule); one-click extraction of captured `Set-Cookie` and `Cookie` headers straight into the Cookie Jar.
- **Multi-Environment Matrix, GraphQL Docs Explorer & Standalone HTML Test Reports**: Spreadsheet-style cross-environment variable comparison matrix with missing/diff highlighting and bulk editing; interactive GraphQL Schema Docs Explorer with argument inspector and one-click query/variables stub insertion; Runner side-by-side iteration & step comparison view with standalone self-contained HTML test report export.
- **Status Bar Live Proxy Pill, Command Palette Pro Search & Last-Mile Wiring**: Persistent live System Proxy status toggle pill with capture counter badge in the bottom status bar; `Ctrl+K` Command Palette now fuzzy-searches captured proxy traffic and quick-launches System Proxy and Environment Matrix; completed full Recycle Bin push/restore, Batch Operations persistence, and Remote OpenAPI/Swagger 3-Way Auto-Sync tab inside the Import dialog.

## [0.8.0] - 2027-01-01

### Added
- **Real HTTP/3 (QUIC), Embedded SQLite & Native Oracle TNS**: Desktop native HTTP/3 transport with ALPN negotiation, handshake RTT telemetry, and automatic fallback; embedded full-featured SQLite query/mutation engine with pagination and transactions; Oracle TTC8 wire negotiation with ORDS fallback.
- **Full ES2023 CLI Script Engine & Execution Trace**: Full JavaScript script execution in `apiforge-cli` with `pm.*`, Chai-style `pm.expect`, `CryptoJS`, `dayjs`, `_`, `$faker`, and step-by-step variable diff tracing.
- **AI LLM SSE Stream Renderer & Apifox 4-in-1 Endpoint View**: Automatic streaming aggregator for OpenAI, Claude, Gemini, DeepSeek (collapsible reasoning), and MCP Streamable HTTP with TTFT / tokens-per-second KPIs and tool call cards; integrated Debug / Doc / Cases / Mock endpoint modes.
- **Live Environment IntelliSense, Recycle Bin & Batch Operations**: Live environment variable autocomplete and hover preview across Body and Scripts editors; soft-delete Recycle Bin with 30-day restore; multi-select bulk URL/header/status/timeout editor; full Schema-First & AI context callback wiring.
- **Visual DDT Grid, CI/CD Pipeline Generator & Run Trends**: Interactive spreadsheet dataset editor with single-row debugging, run history pass-rate & latency sparklines, and one-click CI workflow generation (Cloud CI YAML, GitLab CI, Jenkinsfile, Shell).
- **OS System Tray, LAN Companion Pairing, Browser Extension & OAuth2 Slots**: Desktop system tray with one-click System Proxy toggle; Desktop-to-Mobile/HarmonyOS LAN pairing PIN + QR real-time traffic and workspace sync; Chrome/Edge Manifest V3 companion extension bundle exporter; multi-source browser cookie importer (Firefox, Netscape, JSON, headers); OAuth2 multi-account token slots with loopback callback catcher; gRPC metadata presets & timed stream sender; WebRTC WHIP/WHEP signaling & bitrate charts.

## [0.7.0] - 2026-12-31

### Added
- **Pro Response Inspector & Split Compare**: Built-in JSONPath live filter, Hex dump viewer, auto-JWT decoder with expiry badge, sandboxed HTML/media preview, schemaless Protobuf wire decoder, and side-by-side Split Diff drawer.
- **API Cases, Inheritance Chain & Editor IntelliSense**: Named endpoint test cases (`Normal` / `Edge` / `Security` / `Custom`), Collection -> Folder -> Request inheritance chain viewer, and `{{var}}` / `pm.*` / SQL / GraphQL floating autocomplete with live value preview.
- **Schema-First Designer, Interactive Docs Server & Git Text Workspace**: Visual Schema-First field editor syncing to request bodies, assertions, and fault-injected mocks; built-in local/LAN Interactive Docs portal with live Try-it-out; deterministic multi-file YAML directory workspace with Git conflict detection; remote OpenAPI/Swagger 3-way auto-sync.
- **Proxy Compose/Repeat Advanced, Focus/Waterfall & Mobile/TUN Setup**: Inline Compose & Replay, concurrent N x M Repeat Advanced with p50/p95/p99 latency stats, Focus Hosts mode, body full-text search, proportional Waterfall timing bars, multi-NIC LAN IP selector, iOS/Android simulator CA provisioning, native TUN driver inspection, and QUIC/HTTP3 handshake probe.
- **Database Pro Tools, Enhanced CLI Scripts & Context-Aware AI**: SQLite write/CTE/subquery engine, CSV/JSON/SQL export, inline cell edit SQL generator, Oracle TNS framing, Kafka live-tail regex filter, MongoDB aggregation pipeline builder, CLI script standard library (`CryptoJS`/`dayjs`/`_`/`$faker`), and one-click AI error diagnosis, edge-case generation, NL rule synthesis, and traffic anomaly triage.

## [Unreleased]

## [0.6.0] - 2026-12-26

### Added — Full Enterprise Closure: Binary `.saz`/`.chls` Import, WSDL 1.1 SOAP, Apache Thrift & ActiveMQ OpenWire, WebRTC DataChannel, DB Schema Browser + SQLite WAL/JOIN/GROUP BY + MSSQL NTLM + Kafka Snappy/Registry + SSH Password, CLI Full Scripting & SMTP, Team Hub Accounts/Audit/PR/Access-Policy/Encrypted-Env, Runner `setNextRequest`, CryptoJS AES/SHA512, Mock JS Scripts, External Program Hooks, Remote Signed Plugin Catalog, ADB/Frida QA & OS Process Icons
- **Binary Capture Import, WSDL 1.1 SOAP, Thrift, OpenWire, WebRTC, ADB/Frida & OS Process Icons (`capture_import_bin.rs`, `wsdl_parser.rs`, `thrift_openwire.rs`, `device_qa_bridge.rs`, `process_icon.rs`, `webrtcClient.ts`)**:
  - Added pure-Rust Fiddler `.saz` (ZIP DEFLATE) and Charles `.chls` (GZIP + Java serialization) binary archive importers directly in Proxy Capture Tree alongside OS-resolved process icon badges.
  - Added WSDL 1.1 XML parser generating ready-to-run SOAP 1.1 collections inside Import Modal.
  - Added pure-Rust Apache Thrift Binary Protocol RPC client, ActiveMQ OpenWire v12 wire client, browser-native WebRTC DataChannel debugger, and ADB/Frida authorized local QA device helper panel.
- **Enterprise Database Deep Closure (`db_introspect.rs`, `db_sqlite_wal.rs`, `db_sqlite_sql.rs`, `db_mssql.rs`, `kafka_sasl.rs`, `ssh_tunnel.rs`, `DbSchemaBrowserDrawer.tsx`)**:
  - Added universal `db_introspect_schema` database table/column browser across MySQL, PostgreSQL, SQL Server, SQLite, ClickHouse, Oracle, and MongoDB with 1-click "Save as Schema Model" and 1-click SSH Tunnel routing.
  - Upgraded pure SQLite engine with `-wal` Write-Ahead Log frame overlay, `DISTINCT`, `GROUP BY`/`HAVING`, and `INNER`/`LEFT JOIN`; upgraded SQL Server with NTLMv2 SSPI authentication and multi-resultset support; upgraded Kafka with pure-Rust Snappy decompression, Consumer Group `OffsetFetch`/`OffsetCommit`, and Schema Registry HTTP fetch; added SSH tunnel password authentication support.
- **CLI Full Control-Flow Scripting & SMTP Alerts, Team Hub Enterprise Governance, External Program Hooks & Remote Signed Plugin Catalog (`cli_script.rs`, `team_hub_enterprise.rs`, `ext_program.rs`, `plugin_registry_remote.rs`, `TeamHubEnterpriseTab.tsx`)**:
  - Upgraded `apiforge-cli` with `if`/`else`, `for` loops, `pm.execution.setNextRequest`, `pm.sendRequest`, and `--smtp-*` email alerts.
  - Added Team Hub salted PBKDF2 user accounts & login, immutable audit log, PR change proposal review & merge workflow, Docs/Mock password & IP allowlist protection, and AES-256-GCM end-to-end encrypted environment sync.
  - Added workspace-confined External Program Hook runner (`python`/`node`/`java_jar`/`shell` + `pm.external.run`) and Remote Plugin Catalog fetcher with SHA-256 & Ed25519 signature verification.
- **Runner Control Flow, CryptoJS AES/SHA512, Programmable Mock JS & DAG Edge Editor (`scriptedRunner.ts`, `scriptAesSha512.ts`, `mockScriptEval.ts`, `DagEdgeEditPopover.tsx`)**:
  - Wired `pm.execution.setNextRequest`, `iterationData`, and `collectionVariables` into `runScriptedCollection`; added pure-JS synchronous `SHA512`, `HmacSHA512`, and `AES.encrypt/decrypt` to `require('crypto-js')`; added programmable JS Dynamic Script Mock responses; added DAG edge `varMapping` editor popover and `Shift+Drag` marquee box multi-select.
- **17-Locale Parity**: Synchronized all 100 new UI keys (1,342 total keys) across all 17 supported locales.

## [0.5.0] - 2026-12-26

### Added — Complete Enterprise Closure: CLI Webhook/Scripts, Persistent TLS Team Hub, SOCKS5 RFC 1929, Isolated Proxy Browser, Enterprise DB Auth/SQL/AMQP/STOMP/SSH Tunnel, Protobuf WKT/mTLS, GraphQL Subscriptions, Advanced Mock Expectations, Multi-Format Capture Import, HTTP/3 Runner, Script `require()` + `setNextRequest`, True Branching DAG, Schema Models Studio, Ramp-Up Load Charts & Offline/BYOK AI Assistant
- **CLI `--webhook` & Headless Script Evaluator (`cli_webhook.rs`, `cli_script.rs`, `crates/apiforge-cli/src/main.rs`)**:
  - Added `--webhook <url>` and `--webhook-on-fail` across `apiforge-cli run` and `apiforge-cli flow` (auto-formatting Feishu, DingTalk, WeCom, Slack, and generic JSON alerts) so OS Monitor Daemon tasks execute end-to-end.
  - Added built-in headless pre/post script evaluation (`pm.environment.*`, `pm.globals.*`, `pm.collectionVariables.*`, `pm.test`, `pm.expect`, `pm.response.to.have.status`).
- **Team Hub Persistence, Merge History, HTTPS/TLS & Try-It Proxy + SOCKS5 Auth & Isolated Browser (`team_hub.rs`, `team_hub_extra.rs`, `proxy_socks.rs`, `browser_launcher.rs`, `TeamHubModal.tsx`, `ProxyCaptureTree.tsx`, `ProxySpecialInspectors.tsx`)**:
  - Persisted Team Hub RBAC tokens & collection revision snapshots to workspace assets, added `POST /api/collections/merge` (request-ID merge), `GET /api/history`, SSRF-safe `POST /api/try-it` CORS proxy, optional HTTPS/TLS mode, and frontend Live SSE auto-sync.
  - Implemented RFC 1929 SOCKS5 username/password authentication (`0x02`) and a 1-click Isolated Proxy Browser launcher (Chrome / Edge / Brave / Firefox with clean temp profile).
  - Upgraded Proxy Workbench with dual **Apps / Domains Tree**, multi-format **Capture Session Importer** (HAR 1.2, Charles `.chlsj`/`.xml`, Fiddler, Proxyman), and specialized **GraphQL / gRPC Protobuf / Hex Dump / Media & PDF** payload inspectors.
- **Enterprise Database Protocols, RabbitMQ AMQP, STOMP, SSH Tunnel & HTTP/3 Request Runner (`db_mssql.rs`, `db_mssql_types.rs`, `db_sqlite_btree.rs`, `db_sqlite_sql.rs`, `db_oracle.rs`, `db_mongo.rs`, `kafka_wire.rs`, `kafka_sasl.rs`, `amqp_stomp.rs`, `ssh_tunnel.rs`, `http3_client.rs`, `ExtraProtocolsV050Panel.tsx`)**:
  - Upgraded SQL Server TDS 7.4 with TDS-framed TLS PreLogin handshake (`TdsTlsStream`) and extended date/time/money/XML column decoding.
  - Upgraded pure-Rust SQLite B-Tree reader with overflow page chains and a full read-only SQL evaluator (`WHERE`, `LIKE`, `IN`, `IS NULL`, `ORDER BY`, `LIMIT/OFFSET`, `COUNT/SUM/MIN/MAX/AVG`).
  - Upgraded Oracle TCP 1521 with TTC protocol negotiation, MongoDB with TLS + SCRAM-SHA-256 + `mongodb+srv://`, and Kafka with SASL PLAIN/SCRAM-SHA-256 + RecordBatch v2 (plain & GZIP) + Consumer Groups (`ListGroups`).
  - Added pure-Rust **RabbitMQ AMQP 0-9-1**, **STOMP 1.2**, **GraphQL Subscriptions (`graphql-transport-ws` / `graphql-ws`)**, **tRPC v10/v11**, **SSH Tunnel Manager**, and **HTTP/3 QPACK Request Runner**.
- **Protobuf `oneof`/`map`/Well-Known Types, gRPC mTLS & Advanced Mock Expectations (`proto_wkt.rs`, `proto_codec.rs`, `grpc_bidi.rs`, `grpc_client.rs`, `mock_expectations.rs`, `MockExpectationsEditor.tsx`)**:
  - Added Protobuf `oneof`, `map<K, V>`, `Timestamp`, `Duration`, `Struct`/`Value`/`ListValue`, and Wrapper types alongside gRPC client mTLS (`clientCertPath`/`clientKeyPath`/`caCertPath`).
  - Added priority-ordered **Advanced Mock Expectations** matching query params, headers, and JSON body JSONPath with dynamic response template interpolation (`{{$uuid}}`, `{{$timestamp}}`, `{{req.query.*}}`, `{{req.body.*}}`).
- **Postman `require()` Shims + `setNextRequest`, True Branching DAG, Reusable Schema Studio, Endpoint History, Multi-Step Ramp-Up Charts & AI Assistant (`scriptModules.ts`, `asyncScriptRunner.ts`, `flowDagExec.ts`, `FreeDagCanvasView.tsx`, `schemaModels.ts`, `SchemaModelsModal.tsx`, `EndpointLifecycleBar.tsx`, `scenarioBenchmark.ts`, `ScenarioBenchmarkPanel.tsx`, `ai_assistant.rs`, `AiAssistantModal.tsx`)**:
  - Added zero-dependency `require('lodash' | 'dayjs' | 'moment' | 'crypto-js' | 'uuid' | 'ajv' | 'xml2js' | 'cheerio')`, `pm.execution.setNextRequest`, `pm.collectionVariables`, `pm.iterationData`, `pm.cookies`, and `pm.info`.
  - Upgraded Free DAG Canvas & execution engine with **True/False conditional routing ports**, parallel fan-out + join convergence, Undo/Redo stack, multi-select, and live SVG Minimap.
  - Added **Schema Models Studio** (`$ref`/`allOf`/`oneOf`, reverse from JSON, Mock generator, multi-language server scaffolds), **Endpoint Lifecycle & Snapshot Revision History**, **Multi-Step Ramp-Up Load Benchmark** with live SVG RPS/P95/P99/Error chart, and **Offline Smart + BYOK AI API Assistant**.
- **17-Locale Parity**: Synchronized all 158 new UI keys (1,242 total keys) across all 17 supported locales.

## [0.4.0] - 2026-12-25

### Added — Ultimate Full Closure: HTTP/3 QUIC Decrypt & Probe, Transparent SNI/TUN Proxy, Mobile Companion App, SSL Pinning Helper, SQL Server/Oracle/Pure SQLite B-Tree, Protobuf Any, Self-Hosted RBAC Team Hub, 12-Plugin Marketplace + Insights Panel, Free Multi-Edge DAG & OS Monitor Daemon
- **HTTP/3 (QUIC) Initial Decryption & Prober, Transparent SNI/TUN Interceptor, Mobile Companion App & SSL Pinning Diagnostics (`proxy_quic.rs`, `tun_proxy.rs`, `proxy_mobile_companion.rs`, `ProxyAdvancedNetTab.tsx`)**:
  - Added RFC 9000/9001/9369 **QUIC Initial** packet decryption (extracting TLS 1.3 ClientHello SNI & ALPN `h3` directly from captured UDP QUIC datagrams) and an interactive **HTTP/3 (QUIC) Prober** (`Alt-Svc` + UDP QUIC RTT/reachability).
  - Added **Transparent / TUN SNI Proxy** listener (`transparent-mitm`) with process filter, elevation check, and ready-to-run Windows (`netsh` / WinTun) / macOS (`pfctl`) / Linux (`iptables NAT`) setup & teardown scripts.
  - Added zero-CDN **Mobile Companion Capture Web App** served directly on `/mobile` (1-tap Root CA install, Auto-PAC, live mobile traffic feed, MITM ping test) and automatic **SSL Pinning Detection** (`495` MITM TLS alert entries + Android XML / iOS ATS / Frida guide + 1-click MITM bypass).
- **SQL Server (TDS 7.4), Oracle (TNS + ORDS SQL) & Zero-Dependency Pure SQLite B-Tree Engine (`db_mssql.rs`, `db_oracle.rs`, `db_sqlite_btree.rs`, `DevToolsDbTab.tsx`)**:
  - Added native **SQL Server TDS 7.4** client (`PreLogin`, `Login7` with TDS password obfuscation, `SQLBatch`, tabular `COLMETADATA`/`ROW` parser over TCP/TLS).
  - Added **Oracle** dual-mode engine: raw **TNS Connect/Accept/Refuse** TCP handshake + **Oracle ORDS HTTPS REST-SQL** tabular query execution (and desktop `sql`/`sqlplus` fallback).
  - Added zero-dependency **SQLite3 Page-1 & Leaf-Table B-Tree (`0x0D`)** reader so schema & table rows work across every platform without requiring external `sqlite3` or Python binaries.
- **gRPC `google.protobuf.Any` Dynamic Unpacking & Packing (`proto_any.rs`, `proto_codec.rs`)**:
  - Added automatic runtime decoding/encoding of `google.protobuf.Any` fields (`@type` + resolved `ProtoSchema` message fields with clean unknown-type fallback).
- **Self-Hosted Team Collaboration Hub (RBAC + Live SSE Sync + Hosted Docs + Shared Mock Gateway) & Endpoint Review Comments (`team_hub.rs`, `TeamHubModal.tsx`, `EndpointCommentsPanel.tsx`)**:
  - Added built-in **Team Hub** server & client supporting **RBAC Role Tokens (`admin` / `editor` / `viewer`)**, real-time **SSE workspace sync** (`Pull` / `Push`), hosted interactive **Live Docs**, shared **Mock Gateway (`/mock/*`)**, and per-endpoint **Review Comments (`comments/*.yaml`)**.
- **Curated 12-Plugin Marketplace, Declarative `Plugin Insights` Response Panel, Free-Coordinate Multi-Edge DAG Canvas & OS Background Monitor Daemon (`pluginRegistry.ts`, `PluginInsightsTab.tsx`, `freeDagEngine.ts`, `FreeDagCanvasView.tsx`, `monitor_daemon.rs`, `MonitorDaemonModal.tsx`)**:
  - Expanded Local Plugins with a categorized **12-Plugin Curated Registry** and live declarative **`Plugin Insights`** response tab (`ctx.renderWidget(...)` rendering security, PII, SLA latency, CORS, cache, and JSON schema audit cards).
  - Added **Free-Coordinate Multi-Edge DAG Canvas** (`Tree | Canvas | Free DAG` toggle) with arbitrary `(x, y)` positioning, drag-to-wire custom edges with cycle prevention, 1-click Auto Arrange, and topological execution in `flowEngine.ts`.
  - Added **OS Background Monitor Daemon** generator & 1-click installer for Windows Task Scheduler (`schtasks`), macOS `launchd` LaunchAgent, Linux `systemd --user` timer, Crontab, and CI cron workflow YAML.
- **17-Locale Parity**: Synchronized all 102 new UI keys (1,084 total keys) across all 17 supported locales.

## [0.3.0] - 2026-12-25

### Added — Full Local Closure: SQLite/ClickHouse/Dubbo2/Kafka Produce+Consume/Socket.IO v4, Akamai EdgeGrid & OAuth2 Auto-Refresh, SMTP Alerts, Git Branching/Conflicts, Drag-Drop DAG, Local Plugins, PAC + Proxied CLI & LAN Live Docs
- **Expanded Protocols & Databases (`db_sqlite.rs`, `db_clickhouse.rs`, `kafka_wire.rs`, `dubbo_client.rs`, `socketio_client.rs`, `DevToolsExtraProtocols.tsx`, `SocketIoWorkbenchView.tsx`)**:
  - Added **SQLite** local `.db` / `:memory:` SQL query engine (with pure header inspector + tabular results) and **ClickHouse** HTTP/HTTPS SQL execution with automatic tabular view.
  - Upgraded **Kafka** from metadata-only probe to full **Metadata + Produce (CRC32 MessageSet) + Consume (ListOffsets + Fetch)** over TCP/TLS.
  - Added **Apache Dubbo2** binary TCP RPC invoker (FastJSON payload & attachments) inside Dev Toolkit and **Socket.IO v4** live bidirectional debugger (Engine.IO v4 handshake, auto ping/pong, namespaces, Auth JSON, event emit & frame inspector) inside Stream Workbench.
- **Enterprise Auth Complete (`auth_edgegrid.rs`, `AkamaiEdgeGridFields.tsx`, `oauth2AutoRefresh.ts`, `useHttpExecution.ts`)**:
  - Added **Akamai EdgeGrid (`EG1-HMAC-SHA256`)** request signing across HTTP requests, Collection inheritance, cURL, CodeGen, HTML Docs, and Postman/OpenAPI/HTTP exporters.
  - Added **OAuth 2.0 Automatic Silent Token Refresh** (proactive refresh within 60s of expiry and automatic silent refresh + single retry on HTTP `401 Unauthorized`).
- **Scheduled Monitor SMTP Email Alerts (`smtp_alert.rs`, `MonitorSmtpFields.tsx`, `useMonitorScheduler.ts`)**:
  - Added native async **SMTP** client (`STARTTLS`, implicit TLS 465, plaintext, `AUTH PLAIN`/`AUTH LOGIN`, multi-recipient) with 1-click "Send Test Email" and automatic dispatch on monitor alert threshold alongside Webhook alerts.
- **Local Git Branching, Merging & Conflict Resolution (`git_branch_ops.rs`, `GitBranchesPanel.tsx`, `GitSyncModal.tsx`)**:
  - Added branch switcher, inline **Create Branch**, **Merge Branch**, per-file **Stage/Unstage**, and conflict resolution controls (**Keep Ours**, **Keep Theirs**, **Mark Resolved**, **Abort Merge**).
- **Interactive Drag-and-Drop DAG Canvas, Local Plugin System, Auto-PAC + Proxied Command Runner & LAN Live Docs (`flowDragOps.ts`, `FlowCanvasView.tsx`, `pluginEngine.ts`, `PluginsModal.tsx`, `proxy_pac_launch.rs`, `lan_share.rs`)**:
  - Upgraded **Visual Flow Canvas** to support direct drag-and-drop node reordering and reparenting (`Before` / `After` / `IF-Then` / `IF-Else` / `Loop` / `Parallel`) with rubber-band preview, cycle guard, and inline duplicate/delete controls.
  - Added **Local Plugins & Extensions** persisted to workspace `plugins/*.json`, featuring 4 built-in templates and safe isolated `onBeforeRequest` / `onAfterResponse` hooks executed on every HTTP send.
  - Added live **Auto-PAC Server** (`GET /proxy.pac` honoring proxy exclusions), **Run Proxied Command** launcher inside Proxy Terminal Card, and 1-click **LAN Live Docs Share Server** in ExportModal.
- **17-Locale Parity**: Synchronized all 84 new UI keys (982 total keys) across all 17 supported locales.

## [0.2.9] - 2026-12-25

### Added — Complete Parity Finish: DB TLS, MongoDB/MQTT/Kafka, OAuth 1.0a & RS256/ES256 JWT, gRPC Bidi Stream, WSS MITM, PKCS#12, Git Sync, SDK Gen, DAG Canvas & Multi-Platform CLI Release
- **MySQL / PostgreSQL TLS + MongoDB, MQTT 3.1.1 & Kafka Protocol Debuggers (`db_tls.rs`, `extra_protocols.rs`, `DevToolsDbTab.tsx`, `DevToolsMqttTab.tsx`)**:
  - Upgraded MySQL (`CLIENT_SSL` `SSLRequest` + `caching_sha2_password` full TLS auth) and PostgreSQL (`SSLRequest` STARTTLS) SQL clients with optional TLS encryption & certificate verification toggles.
  - Added pure-Rust **MongoDB `OP_MSG` (BSON)** JSON command runner (`ping`, `find`, `listCollections`), **Kafka MetadataRequest v0** cluster broker & topic partition inspector, and **MQTT 3.1.1** Publish / Subscribe debugger (TCP & MQTTS TLS) inside Dev Toolkit.
- **Enterprise Auth Complete: OAuth 1.0a, Asymmetric JWT & OAuth 2.0 Refresh Token (`auth_oauth1.rs`, `oauth2.rs`, `OAuth1AndRefreshFields.tsx`, `JwtBearerFields.tsx`)**:
  - Added RFC 5849 **OAuth 1.0a** signing (`HMAC-SHA1` / `HMAC-SHA256` / `PLAINTEXT`) across HTTP requests, Collection inheritance, cURL, 13-language CodeGen, HTML Docs, and Postman/OpenAPI exports.
  - Upgraded **JWT Bearer** auto-signing to support **`HS256` / `HS384` / `HS512` / `RS256` / `ES256`** (PEM private key signing).
  - Added **OAuth 2.0 Refresh Token** (`grant_type=refresh_token`) exchange bar inside the OAuth 2.0 panel and captured `refresh_token` in token responses.
- **Interactive gRPC Bidirectional Streaming, HTTPS MITM `wss://` Capture, Proxy mTLS, PKCS#12 & Terminal Env Helper (`grpc_bidi.rs`, `proxy_wss.rs`, `p12_loader.rs`, `ProxyTerminalEnvCard.tsx`)**:
  - Added persistent interactive **gRPC Bidirectional / Client Streaming** (`Open Bidi` → `Push Msg` → `Half-Close` → `Close`) over HTTP/2 alongside unary & server-streaming modes.
  - Extended MITM proxy WebSocket capture to **TLS-encrypted `wss://`** connections (`wss-mitm`), added automatic **per-host upstream mTLS client certificate** selection in the proxy, added **PKCS#12 (`.p12`/`.pfx`) + passphrase** mTLS loader, and added a 1-click **Terminal & CLI Proxy Env Helper** (`Bash/Zsh`, `PowerShell`, `CMD`, `Node/Python/Go`).
- **Built-in Local Git Sync, Full-Collection Client SDK Generator, Body `$ref` Schema Picker, Global Monitors + Webhooks & SVG DAG Flow Canvas (`git_ops.rs`, `GitSyncModal.tsx`, `sdkGenerator.ts`, `useMonitorScheduler.ts`, `monitorAlerts.ts`, `FlowCanvasView.tsx`)**:
  - Added 1-click **Local Git Sync** modal (branch/ahead/behind status, file list, colorized unified diff, stage+commit, `pull --ff-only`, `push`, and `git init`) accessible from the Activity Rail and Status Bar.
  - Added **Full-Collection Client SDK Generator** (**TypeScript `fetch`**, **Python `requests.Session`**, **Go `net/http`**) in ExportModal and a 1-click **`$ref / Schema`** mock-fill picker in the JSON Body Editor.
  - Upgraded **Scheduled Monitors** to run globally in the background across all workbench tabs, persist to workspace **`monitors/*.yaml`**, and dispatch automatic **Webhook Alerts** (Feishu/Lark, DingTalk, WeCom, Slack, and generic JSON).
  - Added an interactive zoom/pan **SVG DAG Visual Flow Canvas** (`Tree | Canvas` toggle) inside Visual Test Flow Builder.
- **Headless CLI Upgrades & Multi-Platform Binary Packaging (`crates/apiforge-cli/src/extra_cmds.rs`, `.github/workflows/release.yml`)**:
  - Added **`--data <csv|json>`** data-driven execution to `apiforge-cli run` and a new **`apiforge-cli flow <flow.yaml> --collection <col.yaml>`** headless flow runner with JUnit XML & Markdown reporting.
  - Packaged standalone **`apiforge-cli`** release binaries for Windows x64, macOS arm64/x64, and Linux amd64 alongside every desktop release.
- **17-Locale Parity**: Synchronized all 79 new UI keys (898 total keys) natively across all 17 supported locales.

## [0.2.8] - 2026-12-25

### Added — Ultimate Full Parity: Real SQL Execution, mTLS, gRPC Reflection/Streaming, Python/H2/UDP Proxy, Visual Flows, Monitors, HTML Docs & Headless CLI
- **Real Pure-Rust MySQL & PostgreSQL SQL Execution + Result Table (`db_mysql.rs`, `db_postgres.rs`, `DevToolsDbTab.tsx`)**:
  - Upgraded Database Lab from TCP probe to full wire-protocol SQL execution supporting **MySQL 4.1+** (`mysql_native_password` & `caching_sha2_password`, `COM_QUERY`, OK/ERR/ResultSet rows) and **PostgreSQL v3.0** (Cleartext / MD5 / SCRAM-SHA-256, Simple Query, `RowDescription` / `DataRow`), rendering structured SQL tables directly in Dev Toolkit.
- **Async `pm.sendRequest()` & `pm.db.query()` Scripts + Per-Host mTLS Client Certificates (`asyncScriptRunner.ts`, `tls_certs.rs`, `ClientCertsSection.tsx`)**:
  - Upgraded Pre-request & Post-response HTTP/Runner script sandbox to async execution supporting `await pm.sendRequest(...)` (both Promise and Postman callback style with recursion guard) and `await pm.db.query(...)` / `fox.db.query(...)` for live Redis / MySQL / PostgreSQL assertions & variable extraction.
  - Added per-host **mTLS Client Certificates & Custom CA** (`.pem` cert/key/CA with wildcard host matching) configurable in Settings and automatically applied to matching HTTPS requests.
- **gRPC Server Reflection, Multi-File `.proto` Imports, Gzip Framing & Streaming (`grpc_advanced.rs`, `GrpcWorkbenchView.tsx`)**:
  - Added 1-click **gRPC Server Reflection** (`v1` & `v1alpha` `FileDescriptorProto` wire decoding), multi-file `.proto` upload & recursive `import` resolution, gzip-compressed gRPC frame decompression, and live HTTP/2 streaming invocation with incremental frame viewer.
- **Git YAML Asset Persistence, Cross-Model `$ref`, Spec Diff & Offline Interactive HTML Docs (`assets_store.rs`, `htmlDocExport.ts`, `specDiff.ts`, `SpecDiffView.tsx`)**:
  - Persisted JSON Schema models (`schemas/*.yaml`), saved gRPC specs (`grpc/*.yaml`), saved Socket presets (`sockets/*.yaml`), visual Test Flows (`flows/*.yaml`), and saved Proxy Sessions (`proxy_sessions/*.json`) directly into the Git-friendly local workspace.
  - Added cross-model `$ref: "#/schemas/<ModelName>"` schema validation, **OpenAPI 3.0 / Swagger 2.0 / Postman v2.1 Spec Diff** breaking-change detector, and 1-click **Offline Interactive HTML API Documentation Site** export (zero-CDN, Light/Dark theme, searchable folder sidebar, and live browser "Try It Out").
- **Proxy Deep Upgrades: Local Python Scripts, HTTP/2 ALPN, SOCKS5 UDP Associate & Multi-Session Archive (`proxy_python.rs`, `proxy_h2.rs`, `proxy_socks_udp.rs`, `ProxySessionsBar.tsx`)**:
  - Added **Local Python Proxy Scripting** (`def onRequest`/`def onResponse`) alongside JavaScript inside the Proxy Script tab.
  - Enabled **HTTP/2 ALPN (`h2` + `http/1.1`)** MITM proxy handling, **SOCKS5 UDP Associate (`0x03`)** datagram relay & capture, and workspace **Proxy Capture Sessions** (Save / Load / Switch / Delete).
- **Visual Test Flow Orchestrator, Local Scheduled Monitors & Standalone Headless CI/CD CLI (`flowEngine.ts`, `TestFlowBuilder.tsx`, `MonitorsPanel.tsx`, `crates/apiforge-cli`)**:
  - Upgraded Collection Runner with **List / Flow / Monitors** 3-mode cockpit: build visual Flows with **Request**, **IF/ELSE Condition**, **Loop**, **Delay**, **DB Query**, **Script**, and **Parallel** nodes, plus **Scheduled Local Monitors** with live uptime % and latency sparklines.
  - Added standalone headless **`apiforge-cli`** binary (`run`, `validate`, `export`, `mock`) for running local YAML collections in CI/CD pipelines with JUnit XML & Markdown reports.
- **17-Locale Parity**: Synchronized all 104 new UI keys (819 total keys) natively across all 17 supported locales.

## [0.2.7] - 2026-12-25

### Added — Full Reqable + Apifox + Postman Advanced Protocol, Proxy & Auth Parity
- **Proxy Deep Upgrades (`proxy_socks.rs`, `proxy_process.rs`, `proxy_ws_capture.rs`, `proxy_script.rs`, `proxy_ca_install.rs`, `ProxyScriptTab.tsx`, `ProxyUpstreamSection.tsx`)**:
  - **Unified Multi-Protocol Proxy Port (HTTP / HTTPS / SOCKS4 / SOCKS4a / SOCKS5)**: Single capture port auto-detects `0x04` (SOCKS4/4a), `0x05` (SOCKS5), HTTPS `CONNECT`, and HTTP traffic.
  - **Source Client Process Identification**: Resolves local client process names (Windows / macOS / Linux) for captured traffic with process badges and instant process filter dropdown in `ProxyTrafficList`.
  - **Proxied WebSocket Frame Capture**: Intercepts `101 Switching Protocols` WebSocket upgrades and captures bidirectional RFC 6455 frames (`Text` / `Binary` / `Ping` / `Pong` / `Close`) inspectable in the dedicated **WS Frames** tab.
  - **Live Proxy-Layer JavaScript Scripting**: Real-time `onRequest(context, request)` & `onResponse(context, request, response)` hooks with isolated sandbox, 4 bilingual quick snippets, `json()`/`setJson()`/`context.abort()` helpers, and 5-second timeout fail-open safety.
  - **Upstream / Secondary Proxy Chaining & 1-Click CA Auto-Install**: Forward captured traffic through a secondary HTTP / SOCKS5 proxy (with optional auth & bypass host list) and install the local Root CA directly into the OS trust store in 1 click.
  - **Built-in Protobuf & gRPC Wire Decoder (`protobufDecode.ts`)**: Inspect captured binary Protobuf / 5-byte gRPC framed payloads directly inside `ProxyDetailInspector` as structured JSON without requiring `.proto` files.
- **gRPC / Protobuf & Raw TCP / TLS / UDP Socket Workbenches (`proto_codec.rs`, `grpc_client.rs`, `socket_client.rs`, `GrpcSocketTabs.tsx`)**:
  - Zero-external-compiler `.proto` parser, binary Protobuf wire encoder/decoder, and unary HTTP/2 gRPC invoker (`grpc-status`, `grpc-message`, trailers, raw hex).
  - Native raw **TCP / TLS (SNI) / UDP** socket debugger with UTF-8 & Hex send/view modes and live bidirectional frame stream inside Stream Workbench.
- **Enterprise Auth Suite & OAuth 2.0 Authorization Code + PKCE (`auth_extra.rs`, `oauth2_pkce.rs`, `ExtraAuthFields.tsx`)**:
  - Added **HTTP Digest (RFC 7616 MD5 / SHA-256)** automatic 401 challenge-response, **Hawk (HMAC-SHA256)** request signing, and **NTLMv2 (Type 1/2/3)** challenge-response authentication across HTTP requests, Collection inheritance, cURL, and 13-language CodeGen.
  - Added interactive **OAuth 2.0 Authorization Code + PKCE (S256)** browser login flow with ephemeral `127.0.0.1` loopback callback server and automatic token exchange.
- **Reusable Data Model / JSON Schema Library & Auto Response Validation (`schemaValidator.ts`, `SchemaLibraryModal.tsx`, `SchemaValidateTab.tsx`)**:
  - Create, manage, and bind reusable JSON Schema models, infer schemas from any JSON payload/response in 1 click, generate realistic Mock JSON from schemas, and live-validate HTTP JSON responses with detailed path-level diagnostics.
- **Built-in Redis / MySQL / PostgreSQL Database Debug Lab (`db_client.rs`, `DevToolsDbTab.tsx`)**:
  - Execute live Redis RESP2 commands (`AUTH`, `SELECT`, `PING`, `INFO`, `KEYS`, `GET`, etc.) over TCP and probe MySQL / PostgreSQL TCP reachability, server handshake banners, and connection latency directly from Dev Toolkit.
- **17-Locale Parity**: Synchronized all 91 new UI keys (715 total keys) natively across all 17 supported locales.

## [0.2.6] - 2026-12-25

### Added — Full Reqable MITM Proxy, Traffic Control & Debugging Suite Parity
- **Zero-OpenSSL Pure-Rust HTTPS MITM TLS Decryption & Root CA Manager (`proxy_ca.rs`, `proxy_mitm.rs`)**:
  - Automatically generates and persists an **ApiForge Local MITM Root CA** (`apiforge-root-ca.pem` + `0600` private key) with dynamic per-host leaf certificate signing & in-memory LRU cache (`rcgen` + `tokio-rustls` + `ring`, 100% cross-platform including HarmonyOS arm64).
  - Toggleable **HTTPS MITM Decrypt**, **LAN Mobile Bind (`0.0.0.0`)**, built-in CA certificate download endpoint (`http://<LAN-IP>:<port>/apiforge-ca.crt` & `http://apiforge.ca/cert`), 1-click OS install commands (Windows / macOS / Linux), and a crisp scannable **Mobile Setup SVG QR Code** in the **Cert & QR** tab.
- **Full Reqable Rewrite Engine (All 5 Modes — `proxy_rules.rs`, `ProxyRewriteTab.tsx`)**: Hot-reloaded URL wildcard/`/regex/` + Method rules supporting **Redirect (Map Remote)**, **Replace Request**, **Replace Response (Map Local / Mock)**, **Modify Request** (query/headers/body find-replace), and **Modify Response** (status/headers/body find-replace).
- **Real-Time Interactive Breakpoint Engine (`proxy_breakpoint.rs`, `ProxyBreakpointModal.tsx`)**: Suspend live matching HTTP/HTTPS requests and/or responses mid-flight (`Request` / `Response` / `Both`), edit Method/URL/Status/Headers/Body in real time, then **Execute & Resume**, **Skip (Pass-Through)**, or **Abort (502)**.
- **Domain Mirror, Gateway Traffic Control & Network Throttling (`proxy_rules.rs`, `ProxyRulesTabs.tsx`)**:
  - **Mirror**: Transparent domain-to-domain mapping (e.g. `api.prod.example.com` → `http://127.0.0.1:8080`).
  - **Gateway**: Fine-grained **Block** (custom status/body), **Suspend** (artificial delay ms), and **Allow** rules across both HTTP and HTTPS CONNECT/MITM traffic.
  - **Throttle**: Built-in **4G / Fast 3G / Slow 3G / 2G / Lossy Wi-Fi** presets plus custom Latency (ms), Upload/Download bandwidth caps (KB/s), and random Packet Drop simulation (%).
- **Zero-CA Local Reverse Proxy & 1-Click System Proxy (`reverse_proxy.rs`, `sys_proxy.rs`)**:
  - Spin up multiple local transparent Reverse Proxy listeners (`127.0.0.1:<port>` → `https://target.api.com`, Host rewrite + optional auto-CORS) routed through the full capture/Rewrite/Breakpoint/Throttle pipeline with zero CA installation.
  - Safe cross-platform **1-Click System Proxy** toggle (Windows / macOS / Linux) with automatic cleanup on proxy stop or app exit.
- **Reqable Traffic Inspector Upgrades & Expanded Toolbox**:
  - Multi-facet filters (Method / Status 2xx–5xx / Content-Type / Star Bookmarks), **Domain Tree ↔ Flat List** view, **HAR 1.2 Import & Export**, **Captured Traffic Side-by-Side Diff (Pin A → Compare B)**, **16-byte Hex + ASCII View**, **13-language CodeGen from any captured packet**, and 1-click `+ Rewrite` / `+ Breakpoint` / `+ Mirror` / `+ Block` / `Save as Mock` actions.
  - Expanded Dev Toolkit with **MD5 / SHA-1 / SHA-256 / SHA-512 / HMAC-SHA256 Hash Lab**, **Batch UUID v4**, **QR Code Generator**, **Live Regex Tester**, and **Text/JSON Diff Scratchpad**.
- **17-Locale Parity**: Synchronized all 66 new UI keys (624 total keys) natively across all 17 supported locales.

## [0.2.5] - 2026-12-25

### Added — Full Apifox & Postman Feature Parity + Ergonomic Workbench Layout
- **Ergonomic Apifox/Postman Cockpit Layout**:
  - **Left Activity Rail (56px)**: Dedicated slim vertical mode rail for all 7 workbenches (`HTTP`, `Runner`, `Stream`, `MCP`, `Proxy`, `Mock`, `Benchmark`) plus quick launchers for Dev Toolkit, Keyboard Shortcuts, and Settings—freeing the TopBar for a clean global Command Search pill (`Ctrl/Cmd+Shift+P`), Environment switcher, Quick-Look Eye, Theme, and Locale controls.
  - **Smooth Resizable Panes**: Pointer-draggable resize handles for both Sidebar width (`220px–520px`) and HTTP Request/Response split ratio (`25%–75%` in Horizontal & Vertical layouts), persisted locally with double-click reset.
  - **Bottom Cockpit Status Bar (28px)**: Always-visible status bar with live `Console (N)` drawer toggle, `Cookies (N)`, Workspace path, Active Environment + Globals count, Dev Toolkit, Shortcuts, and Sidebar toggle.
- **Postman-Style Live Global Request Console Drawer**: Docked bottom drawer logging the last 100 executed requests with URL/method/status/log filter, Errors-Only toggle, expandable sent/response headers, and live Pre/Post script logs & `pm.test()` results.
- **Sandboxed Pre-request & Post-response Scripts (`pm.*` & `fox.*`)**: Full support for Postman (`pm.*`) and Apifox (`fox.*`) script syntax (`pm.environment`, `pm.globals`, `pm.variables.replaceIn`, `pm.request.headers/query`, `pm.response.json/to.have.status/header/jsonBody`, `pm.test`, Chai-style `pm.expect` assertion chains, and secret-redacted `console.*`) in an isolated sandbox shadowing browser globals, plus 8 bilingual 1-click code snippets, Postman v2.1 bidirectional `event` import/export, and automatic scripted execution inside Collection Runner.
- **Global Variables & Environment Quick-Look (Eye Popover)**: Workspace-wide `globals` layer inherited beneath every environment profile (active profile overrides matching keys) across Rust core, frontend interpolation, and scripts; Postman-style Eye popover for inline quick-edit, secret reveal, and 1-click `{{key}}` copy.
- **Apifox Visual API Doc Mode & Endpoint Lifecycle Status Badges**: Instant `Debug / Doc` segmented toggle in HTTP Workbench rendering a clean shareable API specification with 1-click **Copy Markdown**, plus color-coded lifecycle status tags (`Developing`, `Testing`, `Completed`, `Deprecated`) shown in both the editor and Sidebar tree.
- **Smart Mock JSON Fill, Auto JSON Array Table Preview & JWT Bearer (HS256) Auto-Sign**:
  - 1-click **Mock Fill** inside JSON body editor to populate realistic domain-aware values (`email`, `phone`, `uuid`, `price`, `createdAt`, etc.) and Raw Content-Type quick presets.
  - Automatic **JSON Array Data Table** renderer inside Response Preview with 1-click **Export CSV**, plus **Word Wrap** and **Line Numbers** toggles in Response Body viewer and 1-click **`+ Env`** variable writer in JSON Tree.
  - Zero-dependency pure-Rust **JWT Bearer (HS256)** auto-signer (Header or Query param, automatic `iat` injection, secret redaction across Wire Console, exports, and CodeGen).
  - HTTP Method Filter pills (`ALL/GET/POST/PUT/DEL`), Expand/Collapse All folders, inline `+ Folder` creator, right-click context menus on Sidebar requests and TabStrip tabs (`Close Saved Tabs`), and native Header name/value `<datalist>` autocomplete.
- **17-Locale Parity**: Synchronized all 44 new UI keys (558 total keys) natively across all 17 supported locales.

## [0.2.4] - 2026-12-24

### Added — Competitor Parity: AWS SigV4, Data-Driven Runner, Insomnia/`.http` & Wire Console
- **Zero-Dependency Native AWS Signature v4 Auth (`AuthConfig::AwsSigV4`)**: Pure-Rust FIPS 180-4 SHA-256 + RFC 2104 HMAC-SHA256 signer supporting request-level and collection-level inheritance (`Access Key`, `Secret Key`, `Region`, `Service`, optional `Session Token` with automatic `x-amz-security-token` redaction across Wire Console, Proxy, History, cURL, and 13-language CodeGen).
- **Universal Spec Import/Export (Insomnia v4, `.http`/`.rest` & Fetch from URL)**: Auto-detect and import **Insomnia v4** export JSON (preserving nested `request_group` folders, auth, and bodies) and **VS Code REST Client / JetBrains `.http` & `.rest`** files (with `@var = val`, `@name`, `###`, headers, and bodies); added **Fetch from URL** directly inside ImportModal; added **`.http`** collection export alongside Markdown, Postman v2.1, and OpenAPI 3.0.3 (with saved response examples included in exports).
- **Data-Driven Collection Runner (CSV / JSON Datasets & Multi-Iteration)**: Load or paste RFC 4180 CSV or JSON array datasets into Collection Runner, set 1–50 iterations with per-row `{{column}}` + `{{__iteration}}` variable injection, live cancellation, and aggregated Markdown + JUnit XML multi-iteration reports.
- **Saved Response Examples, Wire Console, 1-Click Auto-Assertions & Split Layout**: Added **Console** tab showing actual redacted sent headers, method, final URL, and Redirect badge; **Examples** tab + **Save Example** button (archive up to 20 response snapshots per request, pin as Diff baseline, or turn into a Mock rule); **+ Auto Assert** button to infer status and top-level JSON field assertions in one click; **Collapsible Nested Folder Tree** in the sidebar; and **Side-by-Side ↔ Stacked Split Layout** toggle persisted locally.
- **Stream Workbench AI Presets & WebSocket Auto-Ping Heartbeat**: Added 1-click AI SSE templates (**OpenAI / DeepSeek**, **Anthropic Messages**, **Ollama Local**) and configurable WebSocket **Auto-Ping** keepalive (`Off / 15s / 30s / 60s`).
- **17-Locale Parity**: Synchronized all 32 new UI keys (514 total keys) natively across all 17 supported locales.

## [0.2.3] - 2026-12-24

### Added — Boutique Productivity, Dev Toolkit, AI SSE Aggregator & Full Parity
- **Global Command Palette (`Ctrl/Cmd+Shift+P`), Keyboard Shortcuts (`Ctrl/Cmd+/`) & Focus Mode (`Ctrl/Cmd+B`)**: Fuzzy-search every endpoint across all YAML collections, history entries, environments, workbench modes, themes, and quick actions; toggle sidebar collapse for full-width split view; plus TabStrip Duplicate / Close Other Tabs, Runner step reordering (Move Up / Down), and 1-click Save History to Collection.
- **Built-in API Dev Toolkit (`Ctrl/Cmd+Shift+D`)**: Offline JWT Inspector (with 1-click "Inspect JWT" directly on Bearer auth tokens showing Header/Payload and live expiry status), JSON → TypeScript / Go / Rust struct / JSON Schema code generator (also 1-click "Types" in Response Inspector), and Base64 / URL / Unix Timestamp ↔ ISO-8601 codec utilities.
- **Smart URL Bar, Interactive JSON Tree, Save Response as Mock & GraphQL Schema Explorer**: Paste any `curl ...` command directly into the URL bar for automatic request parsing; 1-click Extract Query Params from URL; live `{{var}}` resolution pills (resolved vs. unresolved warning with jump-to-env); collapsible interactive JSON Tree tab with Copy JSONPath / Copy Value / `+ Var` / `+ Assert`; 1-click **Save as Mock** directly from any HTTP response; GraphQL **Introspect Schema** explorer with searchable Queries/Mutations and 1-click stub insert; and expanded **13-language Code Snippet Generator** (adding HTTPie, PHP cURL, C# HttpClient, Dart http, and Swift URLSession).
- **Stream AI Token Aggregator, Full Proxy Inspector + HAR Export & Benchmark Reports**: Always-visible SSE POST JSON body editor (with automatic `Content-Type: application/json` inference in core SSE client), frame search filter, full JSON Frame Detail viewer, and live **AI Stream Output** assembler supporting OpenAI, DeepSeek reasoning, Anthropic, Gemini, and Ollama streams; full 4-part Proxy Inspector (Request Headers + Request Body + Response Headers + Response Body) with Copy cURL, Save to Collection, and **HAR 1.2 Export**; Benchmark Markdown/JSON report export; and strictly redacted Diagnostics export + Privacy/Terms links in Settings.

### Fixed
- **Lazy 15-Locale Rendering Bug**: Removed stale `useMemo(..., [locale])` around `getDict(locale)` in `App.tsx` so all 15 dynamically loaded locales (`zh-TW`, `ja`, `ko`, `de`, `fr`, `es`, `ru`, `it`, `pt`, `nl`, `tr`, `id`, `vi`, `hi`, `ar`) render immediately on first selection.
- **Collection Auth & Shared Headers Inheritance**: Resolved `AuthConfig::Inherit` and case-insensitive collection base headers consistently across Copy cURL, Code Snippet Generator, Load Benchmark, and Collection Runner (both native and browser preview).
- **Proxy & Mock Port Sync**: Synchronized local port inputs when async startup settings hydrate.

### Added — Postman & Apifox Workbench Parity
- **Multi-Tab Request Workbench & Sidebar Productivity**: Open up to 12 simultaneous request tabs keyed by `(collectionId, requestId)` with O(1) precomputed dirty indicators, per-tab response/error/baseline/loading isolation, sidebar quick search, inline collection rename, and one-click duplicate/delete request actions.
- **Path Variables (`:param` / `{param}`) & Bulk Key-Value Edit**: Auto-detects path variables in URLs (preserving ports and `{{envVar}}` tokens), percent-encodes segments cleanly across HTTP execution, cURL, and 8-language code snippets, and adds a Postman/Apifox-style Bulk Edit toggle (`key: value` / `key=value`, `#` to disable) to all key-value tables.
- **Multipart Form-Data File Uploads & JSON Toolbar**: Pure-Rust RFC 7578 `multipart/form-data` builder (text + file fields, MIME inference, `spawn_blocking` offloaded I/O, single-open regular-file validation, 50 MiB cap, zero-copy single-request body submission), plus JSON Beautify/Minify/Validation controls.
- **Session Cookie Manager & Per-Request Settings**: Thread-safe Cookie Jar with RFC 6265 `Set-Cookie` parsing, subdomain/path/expiry matching, strict HTTPS-only `Secure` enforcement, TLD supercookie rejection, Response Cookies tab, Copy/Save Response Body buttons, and per-request Settings (`description`, `timeoutMs`, `followRedirects`, `verifyTls`, `useCookieJar`).
- **11-Operator Assertions, Smart Mock & Extended Spec Importers**: Expanded assertions with full JSONPath (`status_in`, `header_equals`, ReDoS-bounded `body_matches_regex`, `json_field_exists`, `json_field_not_equals`, `json_array_length`) + quick presets; added `:param`/`{param}` + dynamic template Smart Mock rendering and 1-click Generate Mock Rules from Collection; added Import from File, Swagger 2.0, HAR, and enhanced Postman v2.1 (`basic`/`apikey`/`formdata`) & cURL (`-F`/`-k`) support.
- **Persistent History, Collection Auth/Headers, OAuth 2.0 & Environment Portability**: Added atomic sanitized persistent request history (`history.json`, max 200 entries) with sidebar history search; collection-level shared authentication (`AuthConfig::Inherit`) and base headers (with per-request case-insensitive override across HTTP workbench and Collection Runner); native OAuth 2.0 token helper (`client_credentials` / `password`, secret-scrubbed errors, 1-click save as active environment secret); `.env` & Postman Environment import/export + custom profile add/delete; strict `<iframe sandbox="">` Response Preview tab (250 KB cap); and `Ctrl/Cmd+K/T/W` workbench shortcuts.
- **17-Locale i18n Parity**: Synchronized all 120 new UI strings (388 total keys) natively across all 17 supported locales.

### Added — HarmonyOS NEXT Support (PC 2in1 / Tablet / Phone)
- **Shared Core & HarmonyOS Native Bridge (`apiforge-core` + `apiforge-ohos`)**: Extracted the Tauri-free pure-Rust core crate shared between desktop and HarmonyOS (`aarch64-unknown-linux-ohos`), exposing all 58 ApiForge commands (HTTP/GraphQL/Multipart/Cookies/OAuth 2.0, Collection Runner, WebSocket/SSE, Pro Capture Proxy, Smart Mock, Load Benchmark, and AI MCP Server & Client Studio) plus non-destructive `.trash/` soft-delete and production Ed25519 pubkey enforcement.
- **HarmonyOS NEXT Stage Project (`harmonyos/`)**: Added complete API 12+ (`5.0.0(12)`) HarmonyOS project targeting PC (`2in1`), Tablet (`tablet`), and Phone (`default`) with secure `https://app.apiforge.local` rawfile serving (`fileAccess(false)`, `MixedMode.None`, path-traversal guard), native `DocumentViewPicker` file/folder/export dialogs, `ohos.want.action.viewData` file-open import (`.json`/`.yaml`/`.yml`/`.txt`, 2 MiB cap), `SystemPasteboard` clipboard, adaptive window/system-bar theming, and back-gesture integration.
- **Dual-Host Frontend Bridge & Responsive Layout**: Added `src/services/ohosBridge.ts` with idle-auto-stopping event pumping, transparent routing across desktop/HarmonyOS/preview, collapsible mobile/tablet sidebar drawer, and HarmonyOS cloud CI/Release workflows producing `.hap` / `.app` / project bundles.

### Added — AI MCP Studio (Built-in MCP Server & MCP Client Debugger)
- **Built-in Local AI MCP Server (Streamable HTTP `2025-03-26`)**: Zero-external-dependency local MCP server (`127.0.0.1:<port>/mcp`) exposing 11 practical API tools (`list_collections`, `search_endpoints`, `get_endpoint_detail`, `list_environments`, `export_collection_openapi`, `generate_code_snippet`, `list_recent_history`, opt-in `upsert_endpoint`/`upsert_mock_rule`, and opt-in `send_saved_request`/`run_collection_tests`), 2 resources (`apiforge://collections/<id>`, `apiforge://environments`), and 3 prompts, with 1-click config copy for Cursor, Claude Code, VS Code, Windsurf, Antigravity, and Claude Desktop plus live RAF-batched audit logs.
- **MCP Client Inspector & Debugger**: Interactive Streamable HTTP + SSE MCP debugger with `{{envVar}}` header interpolation, `Mcp-Session-Id` lifecycle, 1-click "Use Local Server", Tools/Resources/Prompts explorers with schema-generated JSON argument templates, and a 60fps `@tanstack/react-virtual` JSON-RPC timeline log.

### Security & Performance Hardening
- **MCP Zero-Trust Guardrails**: Hardcoded loopback binding (`127.0.0.1`), 256-bit OS-CSPRNG Bearer token with constant-time verification, strict `Host`/`Origin` anti-DNS-rebinding (`403`) without wildcard CORS, read-only default scope, hard block on multipart `file` exfiltration via MCP, single-pass base interpolation blocking caller-override and redirect `Location` `{{secret}}` injection, cross-origin redirect auth/body stripping, fail-closed DNS-pinned SSRF protection blocking cloud metadata (AWS/GCP/Azure/Tencent/Alibaba, IPv6 NAT64/6to4/Teredo) and internal MCP/Proxy local ports across both single and runner executions, 1 MiB request / 64 KiB output caps, 16-connection semaphore, and sliding-window rate limiting.
- **Core Parser, Redaction & UI Stability**: Fixed UTF-8 `Set-Cookie` `Expires` slicing safety, infinite chunked trailer loops, Slowloris total read deadlines & write timeouts, TE+CL request smuggling, JSONPath exponential recursive fanout (50k visits / 10k matches cap), longest-first secret redaction across assertions/exports/history/search, Unix `0600` atomic file writes, 2 MiB auto-format guard on large responses, and 100 KB preview guard on MCP tool outputs.

## [0.2.1] - 2026-12-18

### Performance & Memory Safety
- **Pooled Shared Rustls HTTP Clients**: Replaced per-request `reqwest::Client` construction across HTTP requests, Collection Runner, Load Benchmark, Capture Proxy, and SSE with `OnceLock`-cached pooled clients (`pool_max_idle_per_host(32)`, `pool_idle_timeout(60s)`) and per-request `.timeout(...)` on `RequestBuilder`, eliminating repeated ~140-cert WebPKI parsing and enabling real TCP/TLS/HTTP2 Keep-Alive reuse.
- **Streaming Response Body Cap (20 MiB) & Streaming Capture Proxy**: HTTP responses now stream via `response.chunk().await` with a hard 20 MiB memory cap (`truncated: true` banner on overflow) and zero-copy `String::from_utf8` decoding; local capture proxy now streams large (>64 KiB) upstream responses straight to downstream sockets in constant memory while capping capture previews at 8 KiB.
- **High-QPS Load Benchmark Optimizations**: Pre-resolves and pre-prepares static requests (without `{{$...}}` tokens) once before launching workers, merges latency samples and status histograms under a single `Mutex<BenchmarkStats>` with zero-allocation common status keys, and drains response bodies via streaming chunks without full-body allocations.
- **ReDoS Hardening & Lazy Single-Pass JSON Evaluation**: Hardened regex extractors with `RegexBuilder` (`1 MiB` compiled & DFA size limits) and switched assertions + extractors to lazy single-pass JSON parsing (skipping `serde_json::from_str` entirely when no JSON rule is active and sharing one parsed `Value` when both are active).
- **SSE O(N) Byte-Safe Stream Framing & Fast YAML Workspace Checks**: Rewrote SSE chunk parsing to O(N) cursor-based `Vec<u8>` framing (eliminating O(N²) `drain` shifts, fixing multi-byte UTF-8 splits across TCP packets, and capping buffers at 2 MiB); eliminated redundant full-YAML workspace parses in `ensure_workspace_dir` and `refreshEnvironments`.
- **60fps Frontend Rendering & Large Response Guard**: Added RAF-coalesced batching (`createBatchQueue`) for WebSocket/SSE frames, proxy traffic events, mock hit counters, and runner progress ticks; eliminated double `JSON.parse` in `ResponsePanel` via `parseAndFormatJson`; added `useDeferredValue` filtering and a 250 KB large-response preview guard (+ 4,000-line diff guard) with 1-click "Show Full".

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
