#!/usr/bin/env node
/**
 * ApiForge vendor license tool (runs on the seller's machine, never shipped with the app).
 *
 *   node scripts/license-tool.mjs keygen [--out ./license-secrets]
 *       Creates an Ed25519 key pair. Keep the private PEM offline and backed up.
 *       Put the printed public key into the CI secret APIFORGE_LICENSE_PUBKEY.
 *
 *   node scripts/license-tool.mjs issue --key ./license-secrets/apiforge-license-private.pem \
 *       [--edition pro|business] [--seats 1] [--expires never|YYYY-MM-DD] [--count 1]
 *       Prints activation codes (AF1-...) plus a CSV ledger line per code.
 *
 *   node scripts/license-tool.mjs issue --dev ...      Signs with the public DEV seed (test builds only).
 *   node scripts/license-tool.mjs verify <code> [--pubkey <hex>]
 *
 * Key format must stay in sync with src-tauri/src/license/key.rs.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DOMAIN = Buffer.from("APIFORGE-LICENSE-V1");
const DEV_SEED = Buffer.from("APIFORGE-DEV-ONLY-SIGNING-SEED01");
const DEV_PUBKEY = "f35b31ec66308d3a254167bc515629917abcd09dfd58602b4467cb75366a5702";
const EPOCH_MS = Date.UTC(2024, 0, 1);
const EDITIONS = { pro: 1, business: 2 };

function base32(bytes) {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= 0xff;
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

function unbase32(text) {
  const out = [];
  let buffer = 0;
  let bits = 0;
  for (const raw of text.toUpperCase().replace(/[\s-]/g, "")) {
    const ch = raw === "O" ? "0" : raw === "I" || raw === "L" ? "1" : raw;
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error(`invalid character ${raw}`);
    buffer = ((buffer << 5) | v) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

function group(body) {
  return `AF1-${body.match(/.{1,5}/g).join("-")}`;
}

function dayNumber(iso) {
  if (!iso || iso === "never") return 0;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new Error(`bad date ${iso}`);
  const day = Math.floor((ms - EPOCH_MS) / 86_400_000);
  if (day < 1 || day > 0xffff) throw new Error(`date out of range ${iso}`);
  return day;
}

function dayToIso(day) {
  return new Date(EPOCH_MS + day * 86_400_000).toISOString().slice(0, 10);
}

function devPrivateKey() {
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), DEV_SEED]);
  return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

function rawPublicHex(publicKey) {
  return publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) flags[arg.slice(2)] = true;
      else {
        flags[arg.slice(2)] = next;
        i++;
      }
    } else positional.push(arg);
  }
  return { flags, positional };
}

function keygen(flags) {
  const outDir = path.resolve(String(flags.out ?? "license-secrets"));
  fs.mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, "apiforge-license-private.pem");
  if (fs.existsSync(target)) throw new Error(`${target} already exists; refusing to overwrite`);
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(target, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  const hex = rawPublicHex(publicKey);
  fs.writeFileSync(path.join(outDir, "apiforge-license-public.txt"), `${hex}\n`);
  console.log(`Private key: ${target}  (keep offline, back it up, never commit)`);
  console.log(`APIFORGE_LICENSE_PUBKEY=${hex}`);
}

function issue(flags) {
  if (!flags.dev && !flags.key) throw new Error("issue needs --key <private.pem> (or --dev for test codes)");
  const privateKey = flags.dev
    ? devPrivateKey()
    : crypto.createPrivateKey(fs.readFileSync(String(flags.key ?? "")));
  const edition = EDITIONS[String(flags.edition ?? "pro")];
  if (!edition) throw new Error("--edition must be pro or business");
  const seats = Number(flags.seats ?? 1);
  if (!Number.isInteger(seats) || seats < 1 || seats > 255) throw new Error("--seats 1..255");
  const expires = dayNumber(String(flags.expires ?? "never"));
  const issued = Math.floor((Date.now() - EPOCH_MS) / 86_400_000);
  const count = Number(flags.count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 100000) throw new Error("--count 1..100000");
  if (expires !== 0 && expires < issued) throw new Error("--expires is in the past");

  console.log("licenseId,edition,seats,issued,expires,code");
  for (let n = 0; n < count; n++) {
    const id = crypto.randomBytes(8);
    const payload = Buffer.alloc(15);
    payload[0] = 1;
    payload[1] = edition;
    id.copy(payload, 2);
    payload.writeUInt16LE(issued, 10);
    payload.writeUInt16LE(expires, 12);
    payload[14] = seats;
    const sig = crypto.sign(null, Buffer.concat([DOMAIN, payload]), privateKey);
    const code = group(base32(Buffer.concat([payload, sig])));
    const exp = expires === 0 ? "never" : dayToIso(expires);
    console.log(
      `${id.toString("hex").toUpperCase()},${flags.edition ?? "pro"},${seats},${dayToIso(issued)},${exp},${code}`
    );
  }
  if (flags.dev) console.error("WARNING: DEV key — only accepted by builds without APIFORGE_LICENSE_PUBKEY.");
}

function verify(code, flags) {
  const hex = String(flags.pubkey ?? DEV_PUBKEY);
  const raw = unbase32(code.trim().toUpperCase().replace(/^AF1-?/, ""));
  if (raw.length !== 79) throw new Error(`wrong length ${raw.length}`);
  const payload = raw.subarray(0, 15);
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(hex, "hex")]);
  const publicKey = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
  const ok = crypto.verify(null, Buffer.concat([DOMAIN, payload]), publicKey, raw.subarray(15));
  console.log(
    JSON.stringify({
      valid: ok,
      edition: payload[1],
      licenseId: payload.subarray(2, 10).toString("hex").toUpperCase(),
      issued: dayToIso(payload.readUInt16LE(10)),
      expires: payload.readUInt16LE(12) === 0 ? "never" : dayToIso(payload.readUInt16LE(12)),
      seats: payload[14],
    })
  );
  if (!ok) process.exitCode = 1;
}

const [command, ...rest] = process.argv.slice(2);
const { flags, positional } = parseArgs(rest);
try {
  if (command === "keygen") keygen(flags);
  else if (command === "issue") issue(flags);
  else if (command === "verify") verify(positional[0] ?? "", flags);
  else {
    console.log("usage: license-tool.mjs keygen | issue | verify  (see header comment)");
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`license-tool: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
