export interface ProtobufDecodeResult {
  ok: boolean;
  json?: string;
  error?: string;
  frameCount?: number;
  compressed?: boolean;
}

export interface ProtobufBytesDecodeResult {
  ok: boolean;
  value?: unknown;
  error?: string;
  frameCount?: number;
  compressed?: boolean;
}

const MAX_DEPTH = 8;

function parseHexBytes(input: string): Uint8Array | null {
  const stripped = input
    .replace(/0x/gi, "")
    .replace(/[\s:,-]/g, "");
  if (stripped.length === 0 || stripped.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(stripped)) {
    return null;
  }
  const out = new Uint8Array(stripped.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(stripped.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function parseBase64Bytes(input: string): Uint8Array | null {
  const normalized = input.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null;
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function inputToBytes(input: string): Uint8Array | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hex = parseHexBytes(trimmed);
  if (hex) return hex;
  const b64 = parseBase64Bytes(trimmed);
  if (b64) return b64;
  const raw = new Uint8Array(input.length);
  for (let i = 0; i < input.length; i++) raw[i] = input.charCodeAt(i) & 0xff;
  return raw;
}

function readVarint(bytes: Uint8Array, offset: number): { value: bigint; next: number } | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  for (let i = 0; i < 10; i++) {
    if (pos >= bytes.length) return null;
    const b = bytes[pos]!;
    pos += 1;
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
  }
  return null;
}

function isPrintableUtf8(slice: Uint8Array): string | null {
  if (slice.length === 0) return "";
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(slice);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      const ok = code === 9 || code === 10 || code === 13 || (code >= 0x20 && code !== 0x7f);
      if (!ok) return null;
    }
    return text;
  } catch {
    return null;
  }
}

function toHex(slice: Uint8Array): string {
  return Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join("");
}

function decodeFixed64(bytes: Uint8Array, offset: number): number | string {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
  const u64 = view.getBigUint64(0, true);
  const f64 = view.getFloat64(0, true);
  if (Number.isFinite(f64) && Math.abs(f64) >= 1e-12 && Math.abs(f64) <= 1e15) {
    return Number(f64.toPrecision(12));
  }
  if (u64 <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(u64);
  return u64.toString();
}

function decodeFixed32(bytes: Uint8Array, offset: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
  const u32 = view.getUint32(0, true);
  const f32 = view.getFloat32(0, true);
  if (Number.isFinite(f32) && Math.abs(f32) >= 1e-6 && Math.abs(f32) <= 1e9 && u32 > 0x1000000) {
    return Number(f32.toPrecision(7));
  }
  return u32;
}

function appendField(target: Record<string, unknown>, key: string, value: unknown): void {
  if (!(key in target)) {
    target[key] = value;
  } else if (Array.isArray(target[key])) {
    (target[key] as unknown[]).push(value);
  } else {
    target[key] = [target[key], value];
  }
}

function decodeMessage(bytes: Uint8Array, depth: number): Record<string, unknown> | null {
  if (depth > MAX_DEPTH) return null;
  const out: Record<string, unknown> = {};
  let pos = 0;

  while (pos < bytes.length) {
    const tag = readVarint(bytes, pos);
    if (!tag) return null;
    pos = tag.next;
    const wireType = Number(tag.value & 0x7n);
    const fieldNum = tag.value >> 3n;
    if (fieldNum <= 0n || fieldNum > 536870911n) return null;
    const key = fieldNum.toString();

    if (wireType === 0) {
      const val = readVarint(bytes, pos);
      if (!val) return null;
      pos = val.next;
      const decoded = val.value <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(val.value)
        : val.value.toString();
      appendField(out, key, decoded);
    } else if (wireType === 1) {
      if (pos + 8 > bytes.length) return null;
      appendField(out, key, decodeFixed64(bytes, pos));
      pos += 8;
    } else if (wireType === 2) {
      const lenVar = readVarint(bytes, pos);
      if (!lenVar) return null;
      pos = lenVar.next;
      const len = Number(lenVar.value);
      if (!Number.isSafeInteger(len) || len < 0 || pos + len > bytes.length) return null;
      const slice = bytes.subarray(pos, pos + len);
      pos += len;

      const text = isPrintableUtf8(slice);
      if (text !== null) {
        appendField(out, key, text);
      } else {
        const nested = slice.length > 0 ? decodeMessage(slice, depth + 1) : null;
        if (nested && Object.keys(nested).length > 0) {
          appendField(out, key, nested);
        } else {
          appendField(out, key, `hex:${toHex(slice)}`);
        }
      }
    } else if (wireType === 5) {
      if (pos + 4 > bytes.length) return null;
      appendField(out, key, decodeFixed32(bytes, pos));
      pos += 4;
    } else {
      return null;
    }
  }

  return out;
}

function unwrapGrpcFrames(bytes: Uint8Array): {
  frames: Uint8Array[];
  compressed: boolean;
} | null {
  if (bytes.length < 5) return null;
  const frames: Uint8Array[] = [];
  let pos = 0;
  let compressed = false;

  while (pos < bytes.length) {
    if (pos + 5 > bytes.length) return null;
    const flag = bytes[pos]!;
    if (flag !== 0 && flag !== 1) return null;
    if (flag === 1) compressed = true;
    const len =
      (((bytes[pos + 1]! << 24) |
        (bytes[pos + 2]! << 16) |
        (bytes[pos + 3]! << 8) |
        bytes[pos + 4]!) >>>
        0);
    pos += 5;
    if (pos + len > bytes.length) return null;
    frames.push(bytes.subarray(pos, pos + len));
    pos += len;
  }

  return frames.length > 0 ? { frames, compressed } : null;
}

export function decodeProtobufBytes(bytes: Uint8Array): ProtobufBytesDecodeResult {
  if (bytes.length === 0) {
    return { ok: true, value: {}, frameCount: 0 };
  }

  const grpc = unwrapGrpcFrames(bytes);
  if (grpc) {
    if (grpc.compressed) {
      return {
        ok: false,
        compressed: true,
        error: "gRPC frame is compressed (flag=1); decompress before wire decoding.",
      };
    }
    const decodedFrames: Record<string, unknown>[] = [];
    for (const frame of grpc.frames) {
      const msg = decodeMessage(frame, 0);
      if (!msg) {
        decodedFrames.length = 0;
        break;
      }
      decodedFrames.push(msg);
    }
    if (decodedFrames.length === grpc.frames.length) {
      return {
        ok: true,
        value: decodedFrames.length === 1 ? decodedFrames[0] : decodedFrames,
        frameCount: decodedFrames.length,
        compressed: false,
      };
    }
  }

  const raw = decodeMessage(bytes, 0);
  if (!raw) {
    return { ok: false, error: "Input is not a valid Protobuf wire payload." };
  }
  return { ok: true, value: raw, frameCount: 1, compressed: false };
}

export function decodeProtobufWireToJson(input: string): ProtobufDecodeResult {
  const bytes = inputToBytes(input);
  if (!bytes) {
    return { ok: false, error: "Empty or unreadable payload." };
  }
  const res = decodeProtobufBytes(bytes);
  if (!res.ok) {
    return { ok: false, error: res.error, compressed: res.compressed };
  }
  return {
    ok: true,
    json: JSON.stringify(res.value, null, 2),
    frameCount: res.frameCount,
    compressed: res.compressed,
  };
}
