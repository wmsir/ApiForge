# ApiForge — 棱镜接口

**本地优先、Git 友好的全协议 API 调试、AI MCP 工坊、流式观测、抓包代理、Mock 服务与压测工作台**

`ApiForge (cn.fwpt.apiforge)` 基于 Tauri v2 + 纯 Rust（Rustls）+ React 19 构建，同时通过共享纯 Rust 核心 `apiforge-core` 支持 **Windows / macOS (Apple Silicon & Intel) / Linux / HarmonyOS NEXT (PC / 平板 / 手机)**。零云端强制登录、零 OpenSSL/C 依赖，所有接口集合与环境配置均以可读的本地 YAML 文件落盘，天然适配 Git PR 评审与离线隔离内网。

## 核心特性

1. **人体工学三栏驾驶舱布局（全面对标 Apifox & Postman）**：左侧 56px 极简 **Activity Rail 活动导航栏**、顶部无拥挤全局命令搜索框（`Ctrl/Cmd+Shift+P`）与 **环境变量速览弹窗（Eye Quick-Look）**、侧边栏与请求/响应分栏**平滑拖拽调宽/调高（双击复原）**、以及底部 **28px 状态栏 + 可停靠实时全局请求控制台抽屉（Console Drawer）**。
2. **Git 友好本地 YAML 集合、文件夹树、右键菜单与全局变量**：多标签工作台（支持右键复制/关闭其他/关闭已保存标签、左右/上下分屏切换）、HTTP 方法筛选胶囊（`ALL/GET/POST/PUT/DEL`）、文件夹一键展开/折叠与新建子目录、接口生命周期状态标签（开发中/测试中/已完成/已废弃）、**全局共享变量（Globals）+ 环境覆盖继承**、9 种内置动态变量（`{{$uuid}}` 等）及回收站安全删除。
3. **异步前置/后置隔离沙箱脚本（`pm.sendRequest()` + `pm.db.query()`）**：兼容 Postman `pm.*` 与 Apifox `fox.*` 语法，支持 `await pm.sendRequest()` 发起异步子请求、`await pm.db.query()` 直连查询 Redis / MySQL / PostgreSQL、Chai 风格 `pm.expect` 断言链及 8 套双语脚本片段。
4. **HTTP / GraphQL / gRPC / Socket 全协议调试、数据模型校验与企业级鉴权**：
   - **调试 / 文档（Debug / Doc）双模式一键切换**，支持**一键导出零依赖离线交互式 HTML API 文档站（内置 Try It Out 在线试调）**；
   - Bearer / Basic / API Key / **JWT Bearer (HS256 自动签发)** / **AWS Signature v4** / **HTTP Digest (MD5/SHA-256)** / **Hawk (HMAC-SHA256)** / **NTLMv2** / **OAuth 2.0（含浏览器 Authorization Code + PKCE S256）** / **按域名匹配 mTLS 双向客户端证书 + 自定义 CA** / 集合继承鉴权；
   - **Git YAML 持久化数据模型库（`schemas/*.yaml`）**：支持跨模型 `$ref` 引用、一键从响应推断 Schema、按 Schema 生成 Mock 与实时逐路径校验；
   - 响应区支持 **自动换行/行号开关**、**JSON 数组自动表格预览 + 导出 CSV**、JSON 树一键写入环境变量、11 种断言 + 一键自动断言、实际发包报文追踪、保存响应示例、双响应 Diff 与 **13 语言脱敏代码生成**。
5. **全能导入导出与 OpenAPI Spec Diff 变更检测**：支持导入 **cURL / Postman v2.1 / Insomnia v4 / OpenAPI 3.0 / Swagger 2.0 / HAR 1.2 / `.http`/`.rest`**；支持脱敏导出 **Markdown / 交互式离线 HTML 文档站 / Postman v2.1 / OpenAPI 3.0.3 / `.http`**；内置 **OpenAPI / Postman 规范 Diff 对比器**，一键标出新增、删除与破坏性变更接口。
6. **可视化 Test Flow 流程编排、定时巡检 Monitors、独立无头 CLI 与真 SQL 数据库实验室**：
   - 集合巡检器集成 **列表 / 流程编排（IF·ELSE 条件分支 / 循环 / 延时 / DB 节点 / 脚本 / 并发组） / 本地定时监控（Monitors 实时在线率与延迟柱图）** 三大模式，且支持 CSV/JSON 数据驱动与 **Markdown / JUnit XML** 报告；
   - 新增独立无头命令行工具 **`apiforge-cli`**（`run` / `validate` / `export` / `mock`），零 UI 直接接入 Jenkins / GitLab CI / GitHub Actions 流水线；
   - 开发工具箱支持 **Redis RESP2** 及 **MySQL 4.1+ / PostgreSQL v3.0 真实 SQL 查询执行与结果表格渲染**。
7. **Reqable 全功能级 MITM 抓包代理（HTTP/2、SOCKS4/5 TCP+UDP、JS/Python 脚本与多会话归档）**：
   - **单端口全协议抓包**：自动识别 **HTTP / HTTPS (HTTP/2 ALPN + HTTP/1.1) / SOCKS4/4a / SOCKS5 TCP & UDP Associate**，自动解析本机**来源进程名**，支持**一键安装 Root CA**、**LAN 局域网扫码装证书**、**二级/上游级联代理**与 **系统代理一键开关**；
   - **JS + 本机 Python 双引擎代理脚本 & 完整流量控制**：支持 **WebSocket 双向帧抓包**、**JavaScript + 本机 Python 实时代理拦截脚本**、5 模式**重写**、**实时断点**、**镜像**、**网关**、**弱网限速**、**免 CA 反向代理**与 **工作区多会话抓包归档/回放（`proxy_sessions/*.json`）**；
   - **高级流量分析**：方法/状态码/类型/进程/星标多维筛选、**域名树/列表切换**、**Protobuf / gRPC 二进制解码器**、**双抓包 Diff**、**Hex 视图**、**HAR 1.2 双向导入导出**。
8. **AI MCP Studio、gRPC（Reflection + 流式 + 多文件 import + Gzip）与原生 Socket（Git YAML 持久化）**：本地防 SSRF MCP Server & Client；**一键 Server Reflection 服务反射 + 多文件 `.proto` 导入 + Gzip 帧解压 + 流式 gRPC 调试**；**原生 TCP / TLS / UDP Socket 调试器**（均支持工作区 YAML 预设持久化）；智能 Mock 服务与 1–64 并发压测。
9. **17 国语言与三套主题**：完整支持 17 种语言（819 条词条，含阿拉伯语 RTL）与明亮 / 护眼 / 深色三套配色。

## 本地开发与校验

```bash
pnpm install
pnpm typecheck
pnpm guardrails
pnpm test
pnpm build
```

> 正式安装包通过 `.github/workflows/release.yml` 在云端自动构建、校验与签名发布。
