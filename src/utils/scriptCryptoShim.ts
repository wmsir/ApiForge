import { aes256DecryptEnvelope, aes256EncryptEnvelope, hmacSha512Bytes, sha512Bytes } from "./scriptAesSha512";

export interface CryptoWordArray {
  bytes: Uint8Array;
  sigBytes: number;
  toString(encoder?: CryptoEncoder): string;
}

export interface CryptoCipherParams {
  ciphertext: CryptoWordArray;
  salt: CryptoWordArray;
  toString(encoder?: CryptoEncoder): string;
}

export interface CryptoEncoder {
  parse(str: string): CryptoWordArray;
  stringify(wa: CryptoWordArray): string;
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8ToBytes(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < bytes.length ? (bytes[i + 2] ?? 0) : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += B64_CHARS[(n >>> 18) & 63];
    out += B64_CHARS[(n >>> 12) & 63];
    out += i + 1 < bytes.length ? B64_CHARS[(n >>> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64_CHARS[n & 63] : "=";
  }
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "").replace(/=+$/, "");
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = B64_CHARS.indexOf(clean[i] ?? "A");
    const c1 = B64_CHARS.indexOf(clean[i + 1] ?? "A");
    const c2 = i + 2 < clean.length ? B64_CHARS.indexOf(clean[i + 2] ?? "A") : -1;
    const c3 = i + 3 < clean.length ? B64_CHARS.indexOf(clean[i + 3] ?? "A") : -1;
    out.push(((c0 << 2) | (c1 >>> 4)) & 0xff);
    if (c2 >= 0) out.push((((c1 & 0x0f) << 4) | (c2 >>> 2)) & 0xff);
    if (c3 >= 0) out.push((((c2 & 0x03) << 6) | c3) & 0xff);
  }
  return new Uint8Array(out);
}

function wrapBytes(bytes: Uint8Array): CryptoWordArray {
  return {
    bytes,
    sigBytes: bytes.length,
    toString(encoder?: CryptoEncoder): string {
      return encoder ? encoder.stringify(this) : bytesToHex(this.bytes);
    },
  };
}

function toBytes(input: string | CryptoWordArray): Uint8Array {
  if (typeof input === "string") return utf8ToBytes(input);
  if (input && input.bytes instanceof Uint8Array) return input.bytes;
  return utf8ToBytes(String(input ?? ""));
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
const rotl = (x: number, n: number): number => (x << n) | (x >>> (32 - n));

export function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i]!, false);
  return out;
}

const MD5_S = [
  7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21,
];
const MD5_K = Uint32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

export function md5Bytes(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(padLen - 8, bitLen >>> 0, true);
  view.setUint32(padLen - 4, Math.floor(bitLen / 0x100000000), true);

  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) m[i] = view.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f = 0, g = 0;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const s = MD5_S[((i >> 4) << 2) + (i & 3)]!;
      const tmp = d;
      d = c; c = b;
      b = (b + rotl((a + f + MD5_K[i]! + m[g]!) >>> 0, s)) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
  return out;
}

function hmacBytes(hashFn: (d: Uint8Array) => Uint8Array, msg: Uint8Array, key: Uint8Array): Uint8Array {
  const k = key.length > 64 ? hashFn(key) : key;
  const ipad = new Uint8Array(64 + msg.length);
  const opad = new Uint8Array(64 + (hashFn === sha256Bytes ? 32 : 16));
  for (let i = 0; i < 64; i++) {
    const kb = i < k.length ? k[i]! : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }
  ipad.set(msg, 64);
  opad.set(hashFn(ipad), 64);
  return hashFn(opad);
}

const encUtf8: CryptoEncoder = { parse: (s) => wrapBytes(utf8ToBytes(String(s))), stringify: (w) => bytesToUtf8(w.bytes) };
const encHex: CryptoEncoder = { parse: (s) => wrapBytes(hexToBytes(String(s))), stringify: (w) => bytesToHex(w.bytes) };
const encBase64: CryptoEncoder = { parse: (s) => wrapBytes(base64ToBytes(String(s))), stringify: (w) => bytesToBase64(w.bytes) };

export function createCryptoJsShim() {
  return {
    enc: { Utf8: encUtf8, Hex: encHex, Base64: encBase64, Latin1: encUtf8 },
    SHA256: (msg: string | CryptoWordArray): CryptoWordArray => wrapBytes(sha256Bytes(toBytes(msg))),
    SHA512: (msg: string | CryptoWordArray): CryptoWordArray => wrapBytes(sha512Bytes(toBytes(msg))),
    MD5: (msg: string | CryptoWordArray): CryptoWordArray => wrapBytes(md5Bytes(toBytes(msg))),
    HmacSHA256: (msg: string | CryptoWordArray, key: string | CryptoWordArray): CryptoWordArray =>
      wrapBytes(hmacBytes(sha256Bytes, toBytes(msg), toBytes(key))),
    HmacSHA512: (msg: string | CryptoWordArray, key: string | CryptoWordArray): CryptoWordArray =>
      wrapBytes(hmacSha512Bytes(toBytes(msg), toBytes(key))),
    HmacMD5: (msg: string | CryptoWordArray, key: string | CryptoWordArray): CryptoWordArray =>
      wrapBytes(hmacBytes(md5Bytes, toBytes(msg), toBytes(key))),
    AES: {
      encrypt: (plaintext: string | CryptoWordArray, passphrase: string | CryptoWordArray): CryptoCipherParams => {
        const { envelope, salt, ciphertext } = aes256EncryptEnvelope(toBytes(plaintext), toBytes(passphrase));
        const wrapped = wrapBytes(envelope);
        return {
          ciphertext: wrapBytes(ciphertext),
          salt: wrapBytes(salt),
          toString: (encoder?: CryptoEncoder): string => (encoder ? encoder.stringify(wrapped) : bytesToBase64(envelope)),
        };
      },
      decrypt: (cipherInput: string | CryptoCipherParams | CryptoWordArray, passphrase: string | CryptoWordArray): CryptoWordArray => {
        const b64 = typeof cipherInput === "string"
          ? cipherInput
          : "toString" in cipherInput ? cipherInput.toString() : "";
        const raw = base64ToBytes(b64);
        return wrapBytes(aes256DecryptEnvelope(raw, toBytes(passphrase)));
      },
    },
  };
}
