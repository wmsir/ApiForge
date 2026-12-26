const M64 = 0xffffffffffffffffn;
const rotr64 = (x: bigint, n: bigint): bigint => ((x >> n) | (x << (64n - n))) & M64;

const SHA512_IV: readonly bigint[] = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];

const SHA512_K: readonly bigint[] = [
  0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
  0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
  0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
  0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
  0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
  0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
  0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
  0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
  0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
  0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
];

export function sha512Bytes(data: Uint8Array): Uint8Array {
  const padLen = ((data.length + 17 + 127) >> 7) << 7;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = BigInt(data.length) * 8n;
  view.setBigUint64(padLen - 16, 0n, false);
  view.setBigUint64(padLen - 8, bitLen, false);

  const h = [...SHA512_IV];
  const w = new Array<bigint>(80).fill(0n);
  for (let off = 0; off < padLen; off += 128) {
    for (let i = 0; i < 16; i++) w[i] = view.getBigUint64(off + i * 8, false);
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(w[i - 15]!, 1n) ^ rotr64(w[i - 15]!, 8n) ^ (w[i - 15]! >> 7n);
      const s1 = rotr64(w[i - 2]!, 19n) ^ rotr64(w[i - 2]!, 61n) ^ (w[i - 2]! >> 6n);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) & M64;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 80; i++) {
      const S1 = rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n);
      const ch = (e & f) ^ ((~e & M64) & g);
      const t1 = (hh + S1 + ch + SHA512_K[i]! + w[i]!) & M64;
      const S0 = rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) & M64;
      hh = g; g = f; f = e; e = (d + t1) & M64;
      d = c; c = b; b = a; a = (t1 + t2) & M64;
    }
    h[0] = (h[0]! + a) & M64; h[1] = (h[1]! + b) & M64;
    h[2] = (h[2]! + c) & M64; h[3] = (h[3]! + d) & M64;
    h[4] = (h[4]! + e) & M64; h[5] = (h[5]! + f) & M64;
    h[6] = (h[6]! + g) & M64; h[7] = (h[7]! + hh) & M64;
  }
  const out = new Uint8Array(64);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setBigUint64(i * 8, h[i]!, false);
  return out;
}

export function hmacSha512Bytes(msg: Uint8Array, key: Uint8Array): Uint8Array {
  const k = key.length > 128 ? sha512Bytes(key) : key;
  const ipad = new Uint8Array(128 + msg.length);
  const opad = new Uint8Array(128 + 64);
  for (let i = 0; i < 128; i++) {
    const kb = i < k.length ? k[i]! : 0;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }
  ipad.set(msg, 128);
  opad.set(sha512Bytes(ipad), 128);
  return sha512Bytes(opad);
}

const AES_SBOX = new Uint8Array([
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16,
]);
const AES_RCON = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40];
const xtime = (b: number): number => ((b << 1) ^ (b & 0x80 ? 0x1b : 0)) & 0xff;

function expandAes256Key(key: Uint8Array): Uint8Array {
  const rk = new Uint8Array(240);
  rk.set(key.subarray(0, 32));
  for (let i = 8; i < 60; i++) {
    let t0 = rk[(i - 1) * 4]!, t1 = rk[(i - 1) * 4 + 1]!, t2 = rk[(i - 1) * 4 + 2]!, t3 = rk[(i - 1) * 4 + 3]!;
    if (i % 8 === 0) {
      const tmp = t0;
      t0 = AES_SBOX[t1]! ^ AES_RCON[i / 8]!;
      t1 = AES_SBOX[t2]!; t2 = AES_SBOX[t3]!; t3 = AES_SBOX[tmp]!;
    } else if (i % 8 === 4) {
      t0 = AES_SBOX[t0]!; t1 = AES_SBOX[t1]!; t2 = AES_SBOX[t2]!; t3 = AES_SBOX[t3]!;
    }
    rk[i * 4] = rk[(i - 8) * 4]! ^ t0;
    rk[i * 4 + 1] = rk[(i - 8) * 4 + 1]! ^ t1;
    rk[i * 4 + 2] = rk[(i - 8) * 4 + 2]! ^ t2;
    rk[i * 4 + 3] = rk[(i - 8) * 4 + 3]! ^ t3;
  }
  return rk;
}

function aes256EncryptBlock(input: Uint8Array, rk: Uint8Array): Uint8Array {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i++) s[i] = input[i]! ^ rk[i]!;
  for (let r = 1; r <= 14; r++) {
    for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]!]!;
    let t = s[1]!; s[1] = s[5]!; s[5] = s[9]!; s[9] = s[13]!; s[13] = t;
    t = s[2]!; s[2] = s[10]!; s[10] = t; t = s[6]!; s[6] = s[14]!; s[14] = t;
    t = s[15]!; s[15] = s[11]!; s[11] = s[7]!; s[7] = s[3]!; s[3] = t;
    if (r < 14) {
      for (let c = 0; c < 4; c++) {
        const o = c * 4;
        const a0 = s[o]!, a1 = s[o + 1]!, a2 = s[o + 2]!, a3 = s[o + 3]!;
        const x = a0 ^ a1 ^ a2 ^ a3;
        s[o] = a0 ^ x ^ xtime(a0 ^ a1);
        s[o + 1] = a1 ^ x ^ xtime(a1 ^ a2);
        s[o + 2] = a2 ^ x ^ xtime(a2 ^ a3);
        s[o + 3] = a3 ^ x ^ xtime(a3 ^ a0);
      }
    }
    const ro = r * 16;
    for (let i = 0; i < 16; i++) s[i] = s[i]! ^ rk[ro + i]!;
  }
  return s;
}

function aes256CtrCrypt(data: Uint8Array, key: Uint8Array, iv: Uint8Array): Uint8Array {
  const rk = expandAes256Key(key);
  const ctr = new Uint8Array(iv.subarray(0, 16));
  const out = new Uint8Array(data.length);
  for (let off = 0; off < data.length; off += 16) {
    const ks = aes256EncryptBlock(ctr, rk);
    const lim = Math.min(16, data.length - off);
    for (let i = 0; i < lim; i++) out[off + i] = data[off + i]! ^ ks[i]!;
    for (let j = 15; j >= 0; j--) { ctr[j] = (ctr[j]! + 1) & 0xff; if (ctr[j] !== 0) break; }
  }
  return out;
}

const ENVELOPE_MAGIC = [0x41, 0x46, 0x30, 0x31]; // "AF01"

function deriveKeyIv(salt: Uint8Array, passphrase: Uint8Array): { key: Uint8Array; iv: Uint8Array } {
  const material = new Uint8Array(salt.length + passphrase.length);
  material.set(salt, 0);
  material.set(passphrase, salt.length);
  const digest = sha512Bytes(material);
  return { key: digest.subarray(0, 32), iv: digest.subarray(32, 48) };
}

export function aes256EncryptEnvelope(plaintext: Uint8Array, passphrase: Uint8Array): { envelope: Uint8Array; salt: Uint8Array; ciphertext: Uint8Array } {
  const salt = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(salt);
  else for (let i = 0; i < 16; i++) salt[i] = Math.floor(Math.random() * 256);
  const { key, iv } = deriveKeyIv(salt, passphrase);
  const ciphertext = aes256CtrCrypt(plaintext, key, iv);
  const envelope = new Uint8Array(4 + 16 + ciphertext.length);
  envelope.set(ENVELOPE_MAGIC, 0);
  envelope.set(salt, 4);
  envelope.set(ciphertext, 20);
  return { envelope, salt, ciphertext };
}

export function aes256DecryptEnvelope(envelope: Uint8Array, passphrase: Uint8Array): Uint8Array {
  if (envelope.length < 20) return new Uint8Array(0);
  for (let i = 0; i < 4; i++) if (envelope[i] !== ENVELOPE_MAGIC[i]) return new Uint8Array(0);
  const salt = envelope.subarray(4, 20);
  const ciphertext = envelope.subarray(20);
  const { key, iv } = deriveKeyIv(salt, passphrase);
  return aes256CtrCrypt(ciphertext, key, iv);
}
