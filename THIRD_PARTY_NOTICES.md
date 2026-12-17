# Third-Party Notices — ApiForge

ApiForge (`cn.fwpt.apiforge`) builds upon open-source libraries under permissive licenses (MIT / Apache-2.0 / ISC / BSD). All network TLS operations use pure Rustls without linking OpenSSL.

## Core Rust Crates
- **Tauri v2** (`tauri`, `tauri-plugin-dialog`, `tauri-plugin-opener`, `tauri-plugin-log`, `tauri-plugin-single-instance`, `tauri-plugin-updater`, `tauri-plugin-process`) — Apache-2.0 / MIT
- **Tokio** (`tokio`) — MIT
- **Reqwest** (`reqwest` with `rustls-tls`) — MIT / Apache-2.0
- **tokio-tungstenite** (`tokio-tungstenite` with `rustls-tls-webpki-roots`) — MIT
- **futures-util** — MIT / Apache-2.0
- **Serde** (`serde`, `serde_json`, `serde_yaml`) — MIT / Apache-2.0
- **ed25519-dalek** — BSD-3-Clause
- **trash** — MIT
- **url**, **uuid**, **thiserror**, **log** — MIT / Apache-2.0

## Core Frontend Packages
- **React 19** (`react`, `react-dom`) — MIT
- **Vite 6** (`vite`, `@vitejs/plugin-react`) — MIT
- **Tailwind CSS v4** (`tailwindcss`, `@tailwindcss/vite`) — MIT
- **@tanstack/react-virtual** — MIT
- **lucide-react** — ISC
- **Vitest** — MIT
