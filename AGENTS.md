# ApiForge（棱镜接口）工程规范与安全护栏

本文件定义 **ApiForge** 仓库的强制工程与安全护栏，自动化检查由 `scripts/check-guardrails.mjs` 执行。

## 1. 技术栈约束
- **桌面框架**：Tauri v2（Rust 2021 Edition + React 19 + TypeScript 5 + Vite 6 + Tailwind CSS v4）。
- **纯 Rust TLS 零 C 依赖红线**：
  - 网络引擎一律使用纯 Rust `rustls`（`reqwest` with `rustls-tls`、`tokio-tungstenite` with `rustls-tls-webpki-roots`）。
  - **严禁**在 `src-tauri/Cargo.toml` 引入 `openssl` 或 `native-tls`，且仓库内严禁出现任何 C/C++ 源文件（`.c/.cpp/.cc/.cxx/.h/.hpp`）。
- **前端类型安全与虚拟滚动**：
  - 严禁使用 `any` 类型（包括 `: any`、`as any`、`<any>`、`any[]`、`Array<any>` 等）。
  - 实时流帧日志（WebSocket/SSE）与本地抓包代理流量列表必须使用 `@tanstack/react-virtual` 实现虚拟滚动。

## 2. 数据安全与脱敏红线
- **Git 友好本地 YAML 存储**：接口集合与环境变量以明文、diff 友好的 `.yaml` 文件原子写入用户选定目录。
- **安全删除原则**：删除用户接口集合 `.yaml` 文件必须使用 `trash` crate 移入操作系统回收站，严禁在 `src-tauri/src/workspace/` 或 `src-tauri/src/commands/workspace.rs` 中调用 `std::fs::remove_file` / `remove_dir_all`。
- **自动凭据脱敏**：所有敏感响应头与抓包流量中的 `Authorization`、`Cookie`、`Set-Cookie`、`X-Api-Key`、`Proxy-Authorization` 必须自动脱敏，标记 `secret: true` 的环境变量在日志与导出时自动隐藏。
- **离线 Ed25519 授权门控**：Pro 功能（本地抓包代理、本地 Mock 服务、多线程压测工坊）必须在 Rust 后端通过 `LicenseManager::require_pro` 强制校验。

## 3. 代码规模与构建规范
- **单文件行数上限**：每个 `.rs`、`.ts`、`.tsx` 源文件不得超过 **350 行**。
- **云端 Release 规范**：正式安装包打包（`cargo tauri build` / `cargo build --release`）仅在 GitHub Actions 云端执行，本地仅执行轻量校验并及时清理临时缓存。
