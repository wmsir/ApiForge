/** Minimal zero-dependency QR Code generator (Byte mode, ECC Level L, Versions 1-6) returning boolean matrix + SVG. */

const VERSION_DATA_CODEWORDS = [0, 19, 34, 55, 80, 108, 136];
const VERSION_EC_CODEWORDS = [0, 7, 10, 15, 20, 26, 36]; // 1 block for v1-v4, 2 blocks for v5-v6 handled below
const ALIGNMENT_POSITIONS: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j]! ^= poly[j]!;
      next[j + 1]! ^= gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    for (let i = 0; i < ecCount - 1; i++) rem[i] = rem[i + 1]!;
    rem[ecCount - 1] = 0;
    for (let i = 0; i < ecCount; i++) rem[i]! ^= gfMul(gen[i + 1]!, factor);
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, version: number): Uint8Array {
  const totalData = VERSION_DATA_CODEWORDS[version]!;
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const out = new Uint8Array(totalData);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]!;
    out[i] = byte;
  }
  let padIdx = bits.length / 8;
  let toggle = true;
  while (padIdx < totalData) {
    out[padIdx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }
  return out;
}

function buildCodewordsWithEcc(data: Uint8Array, version: number): Uint8Array {
  if (version <= 4) {
    const ec = rsComputeEcc(data, VERSION_EC_CODEWORDS[version]!);
    const combined = new Uint8Array(data.length + ec.length);
    combined.set(data, 0);
    combined.set(ec, data.length);
    return combined;
  }
  // Versions 5 & 6 (ECC L) both use 2 equal blocks (54+54 with 26+26 EC? v5L is 1 block 108/26, v6L is 2 blocks 68/18)
  if (version === 5) {
    const ec = rsComputeEcc(data, 26);
    const combined = new Uint8Array(data.length + ec.length);
    combined.set(data, 0);
    combined.set(ec, data.length);
    return combined;
  }
  // Version 6-L: 2 blocks of 68 data + 18 EC each
  const b1 = data.slice(0, 68);
  const b2 = data.slice(68, 136);
  const e1 = rsComputeEcc(b1, 18);
  const e2 = rsComputeEcc(b2, 18);
  const out = new Uint8Array(136 + 36);
  let p = 0;
  for (let i = 0; i < 68; i++) { out[p++] = b1[i]!; out[p++] = b2[i]!; }
  for (let i = 0; i < 18; i++) { out[p++] = e1[i]!; out[p++] = e2[i]!; }
  return out;
}

function calcFormatBits(mask: number): number {
  const data = (0b01 << 3) | mask; // ECC L = 01
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

export function generateQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 6 && bytes.length + 2 > VERSION_DATA_CODEWORDS[version]!) version++;
  if (version > 6) {
    return generateQrMatrix(text.slice(0, 120));
  }

  const size = version * 4 + 17;
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setModule = (r: number, c: number, dark: boolean, isFunc = true) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      grid[r]![c] = dark;
      if (isFunc) reserved[r]![c] = true;
    }
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inside &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setModule(r0 + dr, c0 + dc, dark, true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }

  const aligns = ALIGNMENT_POSITIONS[version]!;
  for (const r of aligns) {
    for (const c of aligns) {
      if (reserved[r]![c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setModule(r + dr, c + dc, dark, true);
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) { reserved[8]![i] = true; reserved[i]![8] = true; }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![size - 1 - i] = true;
    reserved[size - 1 - i]![8] = true;
  }
  setModule(size - 8, 8, true, true);

  const data = encodeDataCodewords(bytes, version);
  const codewords = buildCodewordsWithEcc(data, version);

  // Place data bits with mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (reserved[r]![c]) continue;
        const cwIdx = bitIdx >> 3;
        const bit = cwIdx < codewords.length ? ((codewords[cwIdx]! >> (7 - (bitIdx & 7))) & 1) === 1 : false;
        bitIdx++;
        const masked = (r + c) % 2 === 0 ? !bit : bit;
        grid[r]![c] = masked;
      }
    }
    upward = !upward;
  }

  // Write format info for mask 0
  const fmt = calcFormatBits(0);
  for (let i = 0; i < 15; i++) {
    const bit = ((fmt >> i) & 1) === 1;
    if (i < 6) grid[i]![8] = bit;
    else if (i < 8) grid[i + 1]![8] = bit;
    else grid[size - 15 + i]![8] = bit;

    if (i < 8) grid[8]![size - 1 - i] = bit;
    else if (i < 9) grid[8]![15 - i] = bit;
    else grid[8]![14 - i] = bit;
  }

  return grid;
}

export function generateQrSvg(text: string, cellSize = 4, quietZone = 3): string {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const total = (n + quietZone * 2) * cellSize;
  const rects: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r]![c]) {
        rects.push(`<rect x="${(c + quietZone) * cellSize}" y="${(r + quietZone) * cellSize}" width="${cellSize}" height="${cellSize}"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><g fill="#0f172a">${rects.join("")}</g></svg>`;
}
