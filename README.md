# ApiForge — 棱镜接口

**本地优先、Git 友好的全协议 API 调试、AI MCP 工坊、流式观测、抓包代理、Mock 服务与压测工作台**

`ApiForge (cn.fwpt.apiforge)` 基于 Tauri v2 + 纯 Rust（Rustls）+ React 19 构建，同时通过共享纯 Rust 核心 `apiforge-core` 支持 **Windows / macOS (Apple Silicon & Intel) / Linux / HarmonyOS NEXT (PC / 平板 / 手机)**。零云端强制登录、零 OpenSSL/C 依赖，所有接口集合与环境配置均以可读的本地 YAML 文件落盘，天然适配 Git PR 评审与离线隔离内网。

## 核心特性

1. **人体工学三栏驾驶舱布局（全面对标 Apifox & Postman）**：左侧 56px 极简 **Activity Rail 活动导航栏**、顶部无拥挤全局命令搜索框（`Ctrl/Cmd+Shift+P`）与 **环境变量速览弹窗（Eye Quick-Look）**、侧边栏与请求/响应分栏**平滑拖拽调宽/调高（双击复原）**、以及底部 **28px 状态栏 + 可停靠实时全局请求控制台抽屉（Console Drawer）**。
2. **Git 友好本地 YAML 集合、文件夹树、右键菜单与全局变量**：多标签工作台（支持右键复制/关闭其他/关闭已保存标签、左右/上下分屏切换）、HTTP 方法筛选胶囊（`ALL/GET/POST/PUT/DEL`）、文件夹一键展开/折叠与新建子目录、接口生命周期状态标签（开发中/测试中/已完成/已废弃）、**全局共享变量（Globals）+ 环境覆盖继承**、9 种内置动态变量（`{{$uuid}}` 等）及回收站安全删除。
3. **异步前置/后置隔离沙箱脚本（`pm.sendRequest()` + `pm.db.query()`）**：兼容 Postman `pm.*` 与 Apifox `fox.*` 语法，支持 `await pm.sendRequest()` 发起异步子请求、`await pm.db.query()` 直连查询 Redis / MySQL / PostgreSQL、Chai 风格 `pm.expect` 断言链及 8 套双语脚本片段。
4. **HTTP / GraphQL / gRPC / Socket.IO v4 / Socket / Dubbo2 全协议调试、数据模型校验与企业级鉴权**：
   - **调试 / 文档（Debug / Doc）双模式一键切换**，支持**一键导出零依赖离线交互式 HTML API 文档站**与 **一键启动局域网实时交互文档共享服务（LAN Live Docs）**；
   - Bearer / Basic / API Key / **JWT Bearer (`HS256`/`HS384`/`HS512`/`RS256`/`ES256`)** / **OAuth 1.0a** / **Akamai EdgeGrid (`EG1-HMAC-SHA256`)** / **AWS Signature v4** / **HTTP Digest** / **Hawk** / **NTLMv2** / **OAuth 2.0（含 PKCE S256 与临期/401 自动静默刷新）** / **按域名 mTLS（PEM + PKCS#12 `.p12`/`.pfx`）+ 自定义 CA** / 集合继承鉴权；
   - **Git YAML 持久化数据模型库（`schemas/*.yaml`）**：支持跨模型 `$ref` 引用、请求体一键从 `$ref / Schema` 填充、一键从响应推断 Schema、按 Schema 生成 Mock 与实时逐路径校验；
   - 响应区支持 **自动换行/行号开关**、**JSON 数组自动表格预览 + 导出 CSV**、JSON 树一键写入环境变量、11 种断言 + 一键自动断言、实际发包报文追踪、保存响应示例、双响应 Diff 与 **13 语言脱敏代码生成**。
5. **全能导入导出、内置本地 Git 同步、整集合客户端 SDK 生成与 OpenAPI Spec Diff**：
   - 支持导入 **cURL / Postman v2.1 / Insomnia v4 / OpenAPI 3.0 / Swagger 2.0 / HAR 1.2 / `.http`/`.rest`**；
   - 支持脱敏导出 **Markdown / 交互式离线 HTML 文档站 / Postman v2.1 / OpenAPI 3.0.3 / `.http` / 整集合客户端 SDK（TypeScript / Python / Go）**；
   - 内置 **本地 Git 同步与分支管理面板**（状态/暂存/差异 Diff/提交/拉取/推送/新建与切换分支/合并与冲突一键解决）、**自托管团队协同中心（RBAC Admin/Editor/Viewer 令牌、实时 SSE 同步、接口评审批注、共享在线文档与团队 Mock 网关）**、**12 款精选本地插件商店与响应洞察面板（`plugins/*.json`）**及 **OpenAPI / Postman 规范 Diff 变更检测**。
6. **自由坐标多边 DAG 编排、后台定时巡检（Webhook + SMTP + OS 常驻服务）、多平台无头 CLI 与全协议数据库实验室**：
   - 集合巡检器集成 **列表 / 流程编排（列表树 ↔ 树形 DAG ↔ 自由 `(x, y)` 坐标多对多连线 DAG 画布） / 后台全局定时巡检（持久化 `monitors/*.yaml` + Webhook/SMTP 告警 + Windows/macOS/Linux 系统级常驻守护任务一键注册）**；
   - 独立无头命令行工具 **`apiforge-cli`**（随 Release 同步发布 Win/macOS/Linux 二进制）支持 `run --data <csv|json>`、`flow <flow.yaml>`、`validate`、`export`、`mock` 并输出 JUnit XML / Markdown 报告；
   - 开发工具箱全面支持 **Redis RESP2**、**MySQL / PostgreSQL TLS 真 SQL**、**SQLite（内置零依赖 B-Tree 读取 + SQL 执行）**、**ClickHouse HTTP/HTTPS SQL**、**SQL Server (TDS 7.4)**、**Oracle (TNS + ORDS SQL)**、**MongoDB BSON OP_MSG**、**Kafka 元数据/生产/消费**、**Dubbo2 RPC** 与 **MQTT 3.1.1（TCP/TLS）**；流式工作台内置 **WebSocket / AI SSE / Socket.IO v4 / gRPC（Reflection + 双向流 + `google.protobuf.Any` 动态解包） / TCP·TLS·UDP Socket**。
7. **Reqable 全功能级 MITM 抓包代理（HTTP/3 QUIC、透明 SNI/TUN、移动端伴侣页、SSL Pinning 诊断、HTTP/2、WSS、代理 mTLS、自动 PAC 与 JS/Python 脚本）**：
   - **单端口全协议抓包**：自动识别 **HTTP / HTTPS (HTTP/2 ALPN + HTTP/1.1) / `ws://` & `wss://` 加密 WebSocket 帧 / SOCKS4/4a / SOCKS5 TCP & UDP Associate**，支持**按域名代理上游 mTLS**、自动解析本机**来源进程名**、**一键安装 Root CA**、**终端/CLI 一键代理环境变量卡片**、**LAN 局域网扫码装证书**、**二级级联代理**与 **系统代理一键开关**；
   - **JS + 本机 Python 双引擎代理脚本 & 完整流量控制**：支持 **WebSocket/WSS 双向帧抓包**、**JavaScript + 本机 Python 实时代理拦截脚本**、5 模式**重写**、**实时断点**、**镜像**、**网关**、**弱网限速**、**免 CA 反向代理**与 **工作区多会话抓包归档/回放（`proxy_sessions/*.json`）**；
   - **高级流量分析**：方法/状态码/类型/进程/星标多维筛选、**域名树/列表切换**、**Protobuf / gRPC 二进制解码器**、**双抓包 Diff**、**Hex 视图**、**HAR 1.2 双向导入导出**。
8. **AI MCP Studio、gRPC（Reflection + 交互式双向流 + 多文件 import + Gzip）与原生 Socket（Git YAML 持久化）**：本地防 SSRF MCP Server & Client；**一键 Server Reflection 服务反射 + 多文件 `.proto` 导入 + Gzip 帧解压 + 交互式双向流（Open / Push / Half-Close / Close）gRPC 调试**；**原生 TCP / TLS / UDP Socket 调试器**（均支持工作区 YAML 预设持久化）；智能 Mock 服务与 1–64 并发压测。
9. **17 国语言、AI 接口助手、数据模型工作室与三套主题**：完整支持 17 种语言（1,242 条词条，含阿拉伯语 RTL）、明亮 / 护眼 / 深色三套配色，内置 **离线智能 + 自带密钥（BYOK / Ollama）AI 接口助手**、**可复用 Schema 数据模型工作室与服务端脚手架**、**多步骤阶梯压测实时曲线**、**AMQP/STOMP/GraphQL 订阅/tRPC/SSH 隧道**、**隔离代理浏览器**与 **多格式抓包会话导入（HAR/Charles/Fiddler/Proxyman）**。

## 本地开发与校验

```bash
pnpm install
pnpm typecheck
pnpm guardrails
pnpm test
pnpm build
```

> 正式安装包通过 `.github/workflows/release.yml` 在云端自动构建、校验与签名发布。
