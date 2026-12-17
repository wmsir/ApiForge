# ApiForge — 棱镜接口

**本地优先、Git 友好的全协议 API 调试、流式观测、抓包代理、Mock 服务与压测工作台**

`ApiForge (cn.fwpt.apiforge)` 基于 Tauri v2 + 纯 Rust（Rustls）+ React 19 构建，零云端强制登录、零 OpenSSL/C 依赖，所有接口集合与环境配置均以清晰的本地 YAML 文件保存，天然适配 Git 团队协作。

## 核心特性

1. **Git 友好本地 YAML 集合与多环境**：支持 `Dev / Staging / Prod` 多环境、`{{variable}}` 模板变量插值、`secret: true` 密钥遮罩、cURL 导入导出、Postman v2.1 / OpenAPI 3.0 导入，删除集合文件安全移入系统回收站。
2. **HTTP / GraphQL 调试与断言引擎**：异步 `reqwest`（纯 Rustls）执行引擎，支持 Bearer / Basic / API-Key 鉴权、JSON / Form / Raw / GraphQL 请求体、自动敏感 Header 脱敏，以及内置断言评估（状态码、耗时阈值、响应体包含、Header 存在、JSON 路径等值）。
3. **WebSocket 与 SSE 实时流观测**：原生 `tokio-tungstenite` WebSocket 双向收发与 `text/event-stream` 逐帧解析（适配大模型流式 API 调试），虚拟滚动日志流畅支撑海量帧。
4. **本地 HTTP 抓包代理（Pro）**：纯 Rust 监听 `127.0.0.1:<port>`，实时转发并记录脱敏流量，支持一键重放至 HTTP 工作台。
5. **本地 Mock HTTP 服务（Pro）**：零依赖启动本地 Mock 服务，支持按方法/路径匹配规则、自定义状态码、延迟模拟（ms）、响应头与 JSON/文本响应体，实时统计命中次数。
6. **多线程压测工坊（Pro）**：基于 Tokio 的并发负载引擎（1–64 并发，1–2000 请求，支持随时取消），实时推送进度并计算精确 QPS、错误率、状态码直方图与 Min / Avg / P50 / P95 / P99 延迟分位。
7. **三套主题与双语界面**：明亮（Light）/ 护眼（Eyecare）/ 深色（Dark）三套配色与中英双语切换，离线 Ed25519（`AF1-`）专业版授权。

## 本地开发与校验

```bash
pnpm install
pnpm typecheck
pnpm guardrails
pnpm test
pnpm build
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

> 正式安装包通过 `.github/workflows/release.yml` 在 GitHub Actions 云端自动构建与签名发布。
