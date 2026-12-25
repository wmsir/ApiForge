import type { ProxyTrafficEntry } from "../types/api";

/** Pure-TypeScript RFC 1321 MD5 implementation returning lowercase hex digest. */
export function computeMd5(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const origBitLen = bytes.length * 8;
  const padLen = ((bytes.length + 8) % 64 === 0 ? 0 : 64 - ((bytes.length + 8) % 64)) + 8;
  const msg = new Uint8Array(bytes.length + padLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const dv = new DataView(msg.buffer);
  dv.setUint32(msg.length - 8, origBitLen >>> 0, true);
  dv.setUint32(msg.length - 4, Math.floor(origBitLen / 0x100000000) >>> 0, true);

  const S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let off = 0; off < msg.length; off += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F = 0, g = 0;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i]! + M[g]!) >>> 0;
      A = D; D = C; C = B;
      const shift = S[i]!;
      B = (B + (((F << shift) | (F >>> (32 - shift))) >>> 0)) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true); odv.setUint32(4, b0, true);
  odv.setUint32(8, c0, true); odv.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function computeDigestHex(
  algo: "SHA-1" | "SHA-256" | "SHA-512",
  input: string
): Promise<string> {
  const buf = await crypto.subtle.digest(algo, new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function computeHmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Formats raw UTF-8 text into a classic 16-byte-per-row hex + ASCII dump for Reqable Hex View. */
export function formatHexDump(text: string, maxBytes = 4096): string {
  if (!text) return "";
  const bytes = new TextEncoder().encode(text).slice(0, maxBytes);
  const lines: string[] = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const addr = off.toString(16).padStart(8, "0");
    const hexParts: string[] = [];
    let ascii = "";
    for (let i = 0; i < 16; i++) {
      if (off + i < bytes.length) {
        const b = bytes[off + i]!;
        hexParts.push(b.toString(16).padStart(2, "0"));
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        hexParts.push("  ");
      }
    }
    lines.push(`${addr}  ${hexParts.slice(0, 8).join(" ")}  ${hexParts.slice(8).join(" ")}  |${ascii}|`);
  }
  return lines.join("\n");
}

/** Parses a HAR 1.2 JSON file into ProxyTrafficEntry items for Reqable HAR replay & inspection. */
export function parseHarToProxyEntries(rawJson: string): ProxyTrafficEntry[] {
  const parsed: unknown = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object") return [];
  const log = (parsed as { log?: { entries?: unknown[] } }).log;
  if (!log || !Array.isArray(log.entries)) return [];
  const out: ProxyTrafficEntry[] = [];
  for (let idx = 0; idx < log.entries.length && out.length < 300; idx++) {
    const item = log.entries[idx] as Record<string, unknown>;
    const req = (item?.request ?? {}) as Record<string, unknown>;
    const resp = (item?.response ?? {}) as Record<string, unknown>;
    const url = typeof req.url === "string" ? req.url : "";
    if (!url) continue;
    let host = "";
    try { host = new URL(url).host; } catch { /* ignore */ }
    const mapHdrs = (arr: unknown) =>
      Array.isArray(arr)
        ? arr
            .filter((h): h is { name: string; value: string } => Boolean(h && typeof (h as { name?: unknown }).name === "string"))
            .map((h) => ({ key: h.name, value: String(h.value ?? ""), enabled: true }))
        : [];
    const reqHeaders = mapHdrs(req.headers);
    const respHeaders = mapHdrs(resp.headers);
    const postData = (req.postData ?? {}) as { text?: unknown };
    const content = (resp.content ?? {}) as { text?: unknown; mimeType?: unknown; size?: unknown };
    const respText = typeof content.text === "string" ? content.text.slice(0, 8192) : "";
    out.push({
      id: `har-${Date.now()}-${idx}`,
      timestampMs: Date.parse(String(item.startedDateTime ?? "")) || Date.now(),
      method: typeof req.method === "string" ? req.method.toUpperCase() : "GET",
      url,
      status: typeof resp.status === "number" ? resp.status : 200,
      durationMs: Math.max(0, Math.round(Number(item.time ?? 0))),
      requestHeaders: reqHeaders,
      responseHeaders: respHeaders,
      requestBodyPreview: typeof postData.text === "string" ? postData.text.slice(0, 8192) : "",
      responseBodyPreview: respText,
      sizeBytes: typeof content.size === "number" && content.size >= 0 ? content.size : respText.length,
      protocol: url.startsWith("https://") ? "https-mitm" : "http",
      host,
      contentType: typeof content.mimeType === "string" ? content.mimeType.split(";")[0] ?? "" : "",
      tags: ["har"],
    });
  }
  return out;
}
