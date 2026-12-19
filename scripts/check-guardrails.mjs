#!/usr/bin/env node
/**
 * ApiForge automated Workspace Rules & Security Guardrails verifier.
 * Fails with exit code 1 if any line ceiling, TypeScript strictness,
 * virtual scrolling, trash safety, pure-Rustls, or zero-C-source guardrail is violated.
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const MAX_LINES = 350;
const violations = [];

const SKIP_DIRS = new Set([
  "node_modules",
  "oh_modules",
  "target",
  "dist",
  "build",
  ".hvigor",
  ".git",
]);

function walk(dir, predicate) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walk(full, predicate));
    } else if (predicate(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, "/");
}

function addViolation(rule, file, detail) {
  violations.push(`[${rule}] ${file}: ${detail}`);
}

function stripTsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

// 1. Line count ceiling (<= 350 lines for EVERY .rs, .ts, .tsx file across src-tauri/, crates/, src/)
const rustFiles = [
  ...walk(path.join(ROOT, "src-tauri"), (_, name) => name.endsWith(".rs")),
  ...walk(path.join(ROOT, "crates"), (_, name) => name.endsWith(".rs")),
];
const tsFiles = walk(path.join(ROOT, "src"), (_, name) => name.endsWith(".ts") || name.endsWith(".tsx"));

for (const file of [...rustFiles, ...tsFiles]) {
  const content = fs.readFileSync(file, "utf-8");
  const lines = content.split(/\r?\n/).length;
  if (lines > MAX_LINES) {
    addViolation("LINE_LIMIT", rel(file), `${lines} lines exceeds limit of ${MAX_LINES}`);
  }
}

// 2. TypeScript strict no-`any` check
const anyRegex =
  /\b(?:as\s+any\b|:\s*any\b|<\s*any\s*>|\bany\s*\[\]|\bArray\s*<\s*any\s*>|\bPromise\s*<\s*any\s*>|\bRecord\s*<[^,>]+,\s*any\s*>)/g;
for (const file of tsFiles) {
  const content = stripTsComments(fs.readFileSync(file, "utf-8"));
  const match = content.match(anyRegex);
  if (match) {
    addViolation("NO_ANY", rel(file), `forbidden \`any\` type usage found: ${match[0]}`);
  }
}

// 3. Ensure @tanstack/react-virtual is actively used in src/
const usesVirtual = tsFiles.some((f) =>
  fs.readFileSync(f, "utf-8").includes("@tanstack/react-virtual")
);
if (!usesVirtual) {
  addViolation("VIRTUAL_SCROLL", "src/", "no component imports `@tanstack/react-virtual`");
}

// 4. Trash safety: no std::fs::remove_file on user collections / workspace files
for (const file of rustFiles) {
  const r = rel(file);
  if (
    r.startsWith("src-tauri/src/workspace/") ||
    r.startsWith("src-tauri/src/commands/workspace.rs") ||
    r.startsWith("crates/apiforge-core/src/workspace/")
  ) {
    const content = fs.readFileSync(file, "utf-8");
    if (/\bremove_file\s*\(/.test(content) || /\bremove_dir_all\s*\(/.test(content)) {
      addViolation(
        "SAFE_TRASH",
        r,
        "remove_file / remove_dir_all forbidden for user collections; must use `trash` crate or safe soft-move"
      );
    }
  }
}

// 5. Cargo.toml guardrails: trash required, pure Rustls only (no native-tls / openssl)
const cargoTomls = [
  "src-tauri/Cargo.toml",
  "crates/apiforge-core/Cargo.toml",
  "crates/apiforge-ohos/Cargo.toml",
];
for (const relToml of cargoTomls) {
  const fullToml = path.join(ROOT, relToml);
  if (!fs.existsSync(fullToml)) {
    if (relToml === "src-tauri/Cargo.toml") {
      addViolation("MISSING_CARGO", relToml, "Cargo.toml is missing");
    }
    continue;
  }
  const cargoToml = fs.readFileSync(fullToml, "utf-8");
  if ((relToml === "src-tauri/Cargo.toml" || relToml === "crates/apiforge-core/Cargo.toml") && !/^\s*trash\s*=/m.test(cargoToml)) {
    addViolation("SAFE_TRASH", relToml, "`trash` crate dependency is required");
  }
  if (/native-tls/i.test(cargoToml) || /\bopenssl\b/i.test(cargoToml)) {
    addViolation(
      "PURE_RUSTLS",
      relToml,
      "OpenSSL / native-tls dependencies are forbidden; must remain pure Rustls"
    );
  }
}

// 6. Zero C/C++ source files in repository
const cppFiles = walk(ROOT, (_, name) => /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/i.test(name));
for (const file of cppFiles) {
  addViolation("NO_C_SOURCES", rel(file), "C/C++ source files are forbidden in repository");
}

if (violations.length > 0) {
  console.error("ApiForge Guardrails FAILED:\n");
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(
  `ApiForge Guardrails PASSED (${rustFiles.length} Rust files, ${tsFiles.length} TS/TSX files verified, max ${MAX_LINES} lines).`
);
