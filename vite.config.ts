import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const pkgJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "package.json"), "utf-8")
) as { version?: string };

const APP_VERSION = pkgJson.version ?? "0.2.9";
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1423,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1424,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: ["es2022", "chrome105", "safari15"],
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("@tanstack")) return "virtual-vendor";
            if (id.includes("@tauri-apps")) return "tauri-vendor";
            if (id.includes("lucide-react")) return "icons";
            if (id.includes("react-dom") || id.includes("/react/") || id.includes("\\react\\")) {
              return "react-vendor";
            }
          }
          return undefined;
        },
      },
    },
  },
});
