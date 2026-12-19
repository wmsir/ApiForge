#!/usr/bin/env node
/**
 * Syncs built frontend assets (`dist/`) into HarmonyOS `rawfile/web/` cleanly.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "..");
const distDir = path.join(root, "dist");
const targetDir = path.join(
  root,
  "harmonyos",
  "entry",
  "src",
  "main",
  "resources",
  "rawfile",
  "web"
);

if (!fs.existsSync(path.join(distDir, "index.html"))) {
  console.error("dist/index.html not found. Run `pnpm build` first.");
  process.exit(1);
}

fs.rmSync(targetDir, { recursive: true, force: true });
fs.mkdirSync(targetDir, { recursive: true });
fs.cpSync(distDir, targetDir, { recursive: true });
console.log(`Synced dist/ -> ${path.relative(root, targetDir).replace(/\\/g, "/")}`);
