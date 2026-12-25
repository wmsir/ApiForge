# ApiForge — 棱镜接口

**本地优先、Git 友好的全协议 API 调试、AI MCP 工坊、流式观测、抓包代理、Mock 服务与压测工作台**

`ApiForge (cn.fwpt.apiforge)` 基于 Tauri v2 + 纯 Rust（Rustls）+ React 19 构建，同时通过共享纯 Rust 核心 `apiforge-core` 支持 **Windows / macOS (Apple Silicon & Intel) / Linux / HarmonyOS NEXT (PC / 平板 / 手机)**。零云端强制登录、零 OpenSSL/C 依赖，所有接口集合与环境配置均以可读的本地 YAML 文件落盘，天然适配 Git PR 评审与离线隔离内网。

## 核心特性

1. **人体工学三栏驾驶舱布局（全面对标 Apifox & Postman）**：左侧 56px 极简 **Activity Rail 活动导航栏**、顶部无拥挤全局命令搜索框（`Ctrl/Cmd+Shift+P`）与 **环境变量速览弹窗（Eye Quick-Look）**、侧边栏与请求/响应分栏**平滑拖拽调宽/调高（双击复原）**、以及底部 **28px 状态栏 + 可停靠实时全局请求控制台抽屉（Console Drawer）**。
2. **Git 友好本地 YAML 集合、文件夹树、右键菜单与全局变量**：多标签工作台（支持右键复制/关闭其他/关闭已保存标签、左右/上下分屏切换）、HTTP 方法筛选胶囊（`ALL/GET/POST/PUT/DEL`）、文件夹一键展开/折叠与新建子目录、接口生命周期状态标签（开发中/测试中/已完成/已废弃）、**全局共享变量（Globals）+ 环境覆盖继承**、9 种内置动态变量（`{{$uuid}}` 等）及回收站安全删除。
3. **前置/后置隔离沙箱脚本（兼容 Postman `pm.*` 与 Apifox `fox.*`）**：内置 8 套双语一键脚本片段，支持 `pm.environment` / `pm.globals` / `pm.variables.replaceIn` / `pm.request.headers` / `pm.response.to.have.status` / `pm.test` 与 Chai 风格 `pm.expect` 断言链，支持 Postman v2.1 `event` 脚本双向导入导出，且自动接入集合巡检器（Collection Runner）按步骤顺序执行。
4. **HTTP / GraphQL / gRPC / Socket 全协议调试、数据模型校验与企业级鉴权**：
   - **调试 / 文档（Debug / Doc）双模式一键切换**，实时渲染接口文档并一键复制 Markdown；
   - Bearer / Basic / API Key / **JWT Bearer (HS256 自动签发)** / **AWS Signature v4** / **HTTP Digest (MD5/SHA-256)** / **Hawk (HMAC-SHA256)** / **NTLMv2** / **OAuth 2.0（含浏览器 Authorization Code + PKCE S256 回调流）** / 集合继承鉴权；
   - **可复用数据模型（JSON Schema 库）与响应自动契约校验**：一键从响应推断 Schema、按 Schema 生成 Mock 数据、实时逐路径高亮响应字段校验错误；
   - JSON 编辑器内置 **一键智能 Mock 数据填充**、请求头键值自动补全、RFC 7578 Multipart 文件上传与 GraphQL Schema 浏览；
   - 响应区支持 **自动换页/行号开关**、**JSON 数组自动表格预览 + 一键导出 CSV**、JSON 树一键写入环境变量、11 种断言 + 一键自动断言、实际发包报文追踪、保存响应示例、双响应 Diff 与 **13 语言脱敏代码生成**。
5. **全能导入导出（含 URL 远程拉取、Insomnia v4 与 `.http` 文件）**：支持从剪贴板、本地文件或远程 URL 导入 **cURL / Postman v2.1（含脚本与 JWT）/ Insomnia v4 / OpenAPI 3.0 / Swagger 2.0 / HAR 1.2 / `.http`/`.rest`**；支持脱敏导出 **Markdown / Postman v2.1 / OpenAPI 3.0.3 / `.http`**。
6. **数据驱动集合巡检器与内置开发工具箱（含 Redis / MySQL / PostgreSQL 调试）**：支持 **CSV / JSON 数据集导入与 1–50 轮迭代**、链式提取与前置/后置脚本执行、导出 **Markdown / JUnit XML** 报告；内置离线 **JWT 解析器**、**JSON → TypeScript / Go / Rust / JSON Schema** 代码生成、**Redis RESP2 实时命令与 MySQL/PostgreSQL 握手探活实验室**，以及 Base64/URL/时间戳/Hash/UUID/二维码/正则/文本 Diff 工具。
7. **Reqable 全功能级 MITM 抓包代理、SOCKS4/5、进程识别、WS 抓包与实时脚本（Pro）**：
   - **单端口全协议抓包 & 一键安装 CA**：自动识别 **HTTP / HTTPS / SOCKS4/4a / SOCKS5**，自动解析本机**来源客户端进程名**并支持按进程筛选；内置本地 Root CA 根证书管理、**一键安装到系统信任存储**、**LAN 局域网扫码装证书**、**二级/上游级联代理（HTTP / SOCKS5）** 以及 **系统代理一键开关（退出自动清理）**；
   - **全套流量控制、WS 抓包与实时 JS 拦截脚本**：支持 **WebSocket 双向消息帧抓包**、**实时代理层 JS 脚本（`onRequest` / `onResponse` 沙箱）**、5 模式**重写（重定向 / 替换请求 / 替换响应 / 修改请求 / 修改响应）**、**实时断点**、**镜像**、**网关（屏蔽/挂起/放行）**、**弱网限速**，以及**免 CA 证书本地透明反向代理**；
   - **高级流量分析**：方法/状态码/类型/进程/星标多维筛选、**域名树/列表切换**、**Protobuf / gRPC 二进制线协议实时解码器**、**双抓包报文 Diff 对比**、**Hex 十六进制视图**、**HAR 1.2 双向导入导出**、任意抓包一键生成 13 语言代码或一键创建重写/断点/镜像/屏蔽/Mock 规则。
8. **AI MCP Studio、gRPC / 原生 Socket / WebSocket / AI SSE、智能 Mock 与多线程压测**：本地防 SSRF MCP Server & Client；**零外部编译器 `.proto` 解析 + HTTP/2 Unary gRPC 调试**；**原生 TCP / TLS (SNI) / UDP Socket 调试器（UTF-8/Hex）**；WebSocket 自动 Ping 心跳与 AI SSE 流式聚合；智能 Mock 服务与 1–64 并发 P50/P95/P99 压测。
9. **17 国语言与三套主题**：完整支持 17 种语言（715 条词条，含阿拉伯语 RTL）与明亮 / 护眼 / 深色三套配色。

## 本地开发与校验

```bash
pnpm install
pnpm typecheck
pnpm guardrails
pnpm test
pnpm build
```

> 正式安装包通过 `.github/workflows/release.yml` 在云端自动构建、校验与签名发布。
