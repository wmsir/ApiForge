# ApiForge — 棱镜接口

**本地优先、Git 友好的全协议 API 调试、AI MCP 工坊、流式观测、抓包代理、Mock 服务与压测工作台**

`ApiForge (cn.fwpt.apiforge)` 基于 Tauri v2 + 纯 Rust（Rustls）+ React 19 构建，同时通过共享纯 Rust 核心 `apiforge-core` 支持 **Windows / macOS (Apple Silicon & Intel) / Linux / HarmonyOS NEXT (PC / 平板 / 手机)**。零云端强制登录、零 OpenSSL/C 依赖，所有接口集合与环境配置均以可读的本地 YAML 文件落盘，天然适配 Git PR 评审与离线隔离内网。

## 核心特性

1. **人体工学三栏驾驶舱布局（全面对标 Apifox & Postman）**：左侧 56px 极简 **Activity Rail 活动导航栏**、顶部无拥挤全局命令搜索框（`Ctrl/Cmd+Shift+P`）与 **环境变量速览弹窗（Eye Quick-Look）**、侧边栏与请求/响应分栏**平滑拖拽调宽/调高（双击复原）**、以及底部 **28px 状态栏 + 可停靠实时全局请求控制台抽屉（Console Drawer）**。
2. **Git 友好本地 YAML 集合、文件夹树、右键菜单与全局变量**：多标签工作台（支持右键复制/关闭其他/关闭已保存标签、左右/上下分屏切换）、HTTP 方法筛选胶囊（`ALL/GET/POST/PUT/DEL`）、文件夹一键展开/折叠与新建子目录、接口生命周期状态标签（开发中/测试中/已完成/已废弃）、**全局共享变量（Globals）+ 环境覆盖继承**、9 种内置动态变量（`{{$uuid}}` 等）及回收站安全删除。
3. **前置/后置隔离沙箱脚本（兼容 Postman `pm.*` 与 Apifox `fox.*`）**：内置 8 套双语一键脚本片段，支持 `pm.environment` / `pm.globals` / `pm.variables.replaceIn` / `pm.request.headers` / `pm.response.to.have.status` / `pm.test` 与 Chai 风格 `pm.expect` 断言链，支持 Postman v2.1 `event` 脚本双向导入导出，且自动接入集合巡检器（Collection Runner）按步骤顺序执行。
4. **HTTP / GraphQL 调试、可视化文档模式、智能 Mock 填充与原生鉴权**：
   - **调试 / 文档（Debug / Doc）双模式一键切换**，实时渲染接口文档并一键复制 Markdown；
   - Bearer / Basic / API Key / **JWT Bearer (HS256 自动签发)** / **AWS Signature v4** / OAuth 2.0 / 集合继承鉴权；
   - JSON 编辑器内置 **一键智能 Mock 数据填充**、请求头键值自动补全、RFC 7578 Multipart 文件上传与 GraphQL Schema 浏览；
   - 响应区支持 **自动换页/行号开关**、**JSON 数组自动表格预览 + 一键导出 CSV**、JSON 树一键写入环境变量、11 种断言 + 一键自动断言、实际发包报文追踪、保存响应示例、双响应 Diff 与 **13 语言脱敏代码生成**。
5. **全能导入导出（含 URL 远程拉取、Insomnia v4 与 `.http` 文件）**：支持从剪贴板、本地文件或远程 URL 导入 **cURL / Postman v2.1（含脚本与 JWT）/ Insomnia v4 / OpenAPI 3.0 / Swagger 2.0 / HAR 1.2 / `.http`/`.rest`**；支持脱敏导出 **Markdown / Postman v2.1 / OpenAPI 3.0.3 / `.http`**。
6. **数据驱动集合巡检器与内置开发工具箱**：支持 **CSV / JSON 数据集导入与 1–50 轮迭代**、链式提取与前置/后置脚本执行、导出 **Markdown / JUnit XML** 报告；内置离线 **JWT 解析器**、**JSON → TypeScript / Go / Rust / JSON Schema** 代码生成及 Base64/URL/时间戳工具。
7. **Reqable 全功能级 MITM 抓包代理、流量改写、断点、镜像、网关、弱网与反向代理（Pro）**：
   - **纯 Rust HTTPS MITM 解密 & 根证书管理**：自动生成并持久化本地 Root CA 根证书、动态签发单域名证书、一键复制 Win/Mac/Linux 安装命令、**LAN 局域网模式 + 移动端扫码下载证书二维码**，以及 **系统代理一键开关（退出自动清理）**；
   - **全套流量控制与改写引擎**：5 模式**重写（重定向 / 替换请求 / 替换响应 / 修改请求 / 修改响应）**、**实时断点（请求/响应传输中暂停篡改或中止）**、**镜像（域名整体映射）**、**网关（屏蔽/挂起/放行）**、**弱网限速（2G/3G/4G/丢包预设与自定义带宽延迟）**，以及**免 CA 证书本地透明反向代理**；
   - **高级流量分析**：方法/状态码/类型/星标多维筛选、**域名树/列表切换**、**双抓包报文 Diff 对比**、**Hex 十六进制视图**、**HAR 1.2 双向导入导出**、任意抓包一键生成 13 语言代码或一键创建重写/断点/镜像/屏蔽/Mock 规则。
8. **AI MCP Studio、WebSocket/AI SSE 流式观测、智能 Mock、多线程压测与全能工具箱**：本地防 SSRF MCP Server & Client；WebSocket 自动 Ping 心跳与 AI SSE 流式聚合；智能 Mock 服务与 1–64 并发 P50/P95/P99 压测；内置 **JWT / JSON 生成类型 / MD5·SHA·HMAC / UUID / 二维码 / 实时正则 / 文本 Diff 工具箱**。
9. **17 国语言与三套主题**：完整支持 17 种语言（624 条词条，含阿拉伯语 RTL）与明亮 / 护眼 / 深色三套配色。

## 本地开发与校验

```bash
pnpm install
pnpm typecheck
pnpm guardrails
pnpm test
pnpm build
```

> 正式安装包通过 `.github/workflows/release.yml` 在云端自动构建、校验与签名发布。
