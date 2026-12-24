# ApiForge — 棱镜接口

**本地优先、Git 友好的全协议 API 调试、AI MCP 工坊、流式观测、抓包代理、Mock 服务与压测工作台**

`ApiForge (cn.fwpt.apiforge)` 基于 Tauri v2 + 纯 Rust（Rustls）+ React 19 构建，同时通过共享纯 Rust 核心 `apiforge-core` 支持 **Windows / macOS (Apple Silicon & Intel) / Linux / HarmonyOS NEXT (PC / 平板 / 手机)**。零云端强制登录、零 OpenSSL/C 依赖，所有接口集合与环境配置均以可读的本地 YAML 文件落盘，天然适配 Git PR 评审与离线隔离内网。

## 核心特性

1. **Git 友好本地 YAML 集合、嵌套文件夹树与多环境**：多标签请求工作台（支持复制标签/关闭其他标签/脏状态保护、**左右/上下分屏布局一键切换**）、按 ` / ` 自动渲染的可折叠嵌套文件夹树、`Dev / Staging / Prod` 与自定义多环境、`.env` / Postman 环境导入导出、`{{variable}}` 实时变量状态指示（绿色已解析 / 琥珀色未定义一键跳转）、9 种内置动态变量（`{{$uuid}}` / `{{$timestamp}}` 等）、集合级公共鉴权与请求头继承，以及系统回收站安全删除（`trash`）。
2. **全能导入导出（含 URL 远程拉取、Insomnia v4 与 `.http` 文件）**：支持从剪贴板、本地文件或**远程 URL**一键导入 **cURL / Postman v2.1 / Insomnia v4 / OpenAPI 3.0 / Swagger 2.0 / HAR 1.2 / VS Code `.http`/`.rest`**；支持脱敏导出 **Markdown（含保存示例） / Postman v2.1 / OpenAPI 3.0.3 / `.http`**。
3. **HTTP / GraphQL 全能调试、AWS SigV4、报文追踪与响应示例**：
   - URL 栏直接粘贴 `cURL` 自动解析填入当前请求、一键提取 URL 查询参数、路径参数（`:param` / `{param}`）自动识别与批量编辑（Bulk Edit）；
   - Bearer / Basic / API Key / **AWS Signature v4（零外部依赖原生签名）** / Collection Inherit 鉴权 + 原生 **OAuth 2.0 Token 获取助手**；
   - JSON（格式化/压缩/校验）/ Form / RFC 7578 Multipart 文件上传 / Raw / **GraphQL（含一键 Introspection Schema 浏览器与查询生成）**；
   - **11 种断言算子 + 响应一键自动生成断言（`+ Auto Assert`）**、响应变量提取器（JSONPath / Header / Regex）、会话 Cookie 管理器、**实际发出报文追踪 Console（展示脱敏实发请求头/最终跳转地址/重定向状态）**、**Saved Response Examples 响应示例归档**（一键设 Diff 基线或存 Mock 规则，自动写入导出文档）、**交互式折叠 JSON 树**、双响应基线 Diff、沙箱预览、**13 语言脱敏代码生成**以及 **一键存为 Mock 规则**。
4. **内置接口开发工具箱与极速命令面板**：
   - 全局命令面板（`Ctrl/Cmd+Shift+P`）跨集合模糊搜索接口、切换环境/工作台/主题，搭配侧边栏专注模式（`Ctrl/Cmd+B`）与快捷键一览（`Ctrl/Cmd+/`）；
   - 内置离线 **JWT 解析器**（支持从 Bearer 令牌一键解析 Header/Payload/有效期）、**JSON → TypeScript / Go / Rust 结构体 / JSON Schema 一键生成**，以及 Base64 / URL / 时间戳编解码器。
5. **数据驱动集合巡检器（Data-Driven Collection Runner）**：支持 **CSV / JSON 数据集导入与多轮迭代（1–50 轮）**、自动注入列名 `{{var}}` 与 `{{__iteration}}`、步骤上下排序、变量链式提取回写、失败即中止与步间延迟，并一键导出 CI 友好的 **Markdown** 与 **JUnit XML** 测试报告。
6. **AI MCP Studio（内置本地 MCP Server + MCP Client 调试器）**：严格绑定 `127.0.0.1` 的 Streamable HTTP MCP 服务端，内置 256-bit Bearer 令牌、防 DNS 重绑定、云元数据 SSRF 阻断、速率限制与实时审计日志，一键复制 Cursor / Claude Code / VS Code / Windsurf / Antigravity / Claude Desktop 配置；配套可视化 MCP Client 调试 Tools / Resources / Prompts。
7. **WebSocket 与 AI SSE 实时流观测**：原生全双工 WebSocket（内置 **15s / 30s / 60s 自动 Ping 心跳保活**）与支持 GET/POST JSON 请求体的 SSE 订阅器，内置 **OpenAI / DeepSeek / Anthropic / Ollama 一键流式预设**、帧搜索筛选、完整 JSON 帧详情查看器，以及 **AI 流式输出聚合器**。
8. **本地抓包代理、智能 Mock 与多线程压测（Pro）**：
   - **本地抓包代理**：HTTP + HTTPS `CONNECT` 隧道、域名通配排除、请求/响应完整头部与报文预览、一键重放、复制 cURL、保存到集合与 **HAR 1.2 导出**；
   - **智能 Mock 服务**：`:param` / `{param}` 路由与动态模板、自动 CORS、从集合或真实响应一键生成 Mock；
   - **多线程压测工坊**：1–64 并发、实时进度、QPS / P50 / P95 / P99 分位统计、状态码直方图及 **Markdown / JSON 压测报告导出**。
9. **17 国语言与三套主题**：完整支持 17 种语言（含阿拉伯语 RTL）与明亮（Light）/ 护眼（Eyecare）/ 深色（Dark）三套配色，内置一键脱敏诊断报告导出。

## 本地开发与校验

```bash
pnpm install
pnpm typecheck
pnpm guardrails
pnpm test
pnpm build
```

> 正式安装包通过 `.github/workflows/release.yml` 在云端自动构建、校验与签名发布。
