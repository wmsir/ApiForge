import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function readText(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf-8");
}

function readJson<T>(relPath: string): T {
  return JSON.parse(readText(relPath)) as T;
}

function extractCargoVersion(relPath: string): string {
  const match = readText(relPath).match(/^version\s*=\s*"([^"]+)"/m);
  return match?.[1] ?? "";
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["build", ".hvigor", "oh_modules", "rawfile"].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

describe("HarmonyOS NEXT Stage project & version parity", () => {
  it("keeps bundleName and versions synchronized across all manifests", () => {
    const pkg = readJson<{ version: string }>("package.json");
    const tauri = readJson<{ version: string; identifier: string }>("src-tauri/tauri.conf.json");
    const appJson = readJson<{
      app: { bundleName: string; versionName: string; versionCode: number };
    }>("harmonyos/AppScope/app.json5");
    const entryPkg = readJson<{ version: string; dependencies: Record<string, string> }>(
      "harmonyos/entry/oh-package.json5"
    );
    const nativeTypesPkg = readJson<{ name: string; version: string; types: string }>(
      "harmonyos/entry/src/main/cpp/types/libapiforge_ohos/oh-package.json5"
    );

    expect(appJson.app.bundleName).toBe(tauri.identifier);
    expect(appJson.app.versionName).toBe(pkg.version);
    expect(appJson.app.versionCode).toBeGreaterThan(0);
    expect(entryPkg.version).toBe(pkg.version);
    expect(entryPkg.dependencies["libapiforge_ohos.so"]).toBe(
      "file:./src/main/cpp/types/libapiforge_ohos"
    );
    expect(nativeTypesPkg.name).toBe("libapiforge_ohos.so");
    expect(nativeTypesPkg.version).toBe(pkg.version);
    expect(extractCargoVersion("src-tauri/Cargo.toml")).toBe(pkg.version);
    expect(extractCargoVersion("crates/apiforge-core/Cargo.toml")).toBe(pkg.version);
    expect(extractCargoVersion("crates/apiforge-ohos/Cargo.toml")).toBe(pkg.version);
  });

  it("declares PC 2in1, tablet, phone deviceTypes and required network permissions", () => {
    const modJson = readJson<{
      module: {
        deviceTypes: string[];
        requestPermissions: Array<{ name: string }>;
        abilities: Array<{ name: string; supportWindowMode?: string[] }>;
      };
    }>("harmonyos/entry/src/main/module.json5");

    expect(modJson.module.deviceTypes).toEqual(expect.arrayContaining(["2in1", "tablet", "default"]));
    const perms = modJson.module.requestPermissions.map((p) => p.name);
    expect(perms).toContain("ohos.permission.INTERNET");
    expect(perms).toContain("ohos.permission.GET_NETWORK_INFO");
    const entryAbility = modJson.module.abilities.find((a) => a.name === "EntryAbility");
    expect(entryAbility?.supportWindowMode).toEqual(
      expect.arrayContaining(["fullscreen", "split", "floating"])
    );
  });

  it("exposes all 8 native core exports with zero C/C++ source files", () => {
    const dts = readText("harmonyos/entry/src/main/cpp/types/libapiforge_ohos/index.d.ts");
    for (const sym of [
      "initRuntime",
      "registerClient",
      "unregisterClient",
      "emitClientEvent",
      "startCommand",
      "invokeCommand",
      "pollEventsFor",
      "shutdownRuntime",
    ]) {
      expect(dts).toContain(`export const ${sym}:`);
    }

    const ohosFiles = walkFiles(path.join(ROOT, "harmonyos"));
    const cFiles = ohosFiles.filter((f) => /\.(c|cc|cpp|cxx|h|hh|hpp|hxx)$/i.test(f));
    expect(cFiles).toEqual([]);
  });
});
