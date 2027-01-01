use std::collections::HashMap;

use boa_engine::{Context, Source};
use serde_json::Value;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct JsVarDiff {
    pub key: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub scope: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct JsExecResult {
    pub ok: bool,
    pub tests: Vec<(String, bool, Option<String>)>,
    pub logs: Vec<String>,
    pub env_updates: HashMap<String, String>,
    pub next_request: Option<String>,
    pub var_diffs: Vec<JsVarDiff>,
    pub error: Option<String>,
}

const JS_PRELUDE: &str = r#"
const __B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function __utf8Bytes(s) {
  const o = []; s = String(s);
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(++i) - 0xdc00);
    if (c < 0x80) o.push(c);
    else if (c < 0x800) o.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) o.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else o.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return o;
}
function __bytesToUtf8(b) {
  let s = '';
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c < 0x80) s += String.fromCharCode(c);
    else if ((c & 0xe0) === 0xc0 && i + 1 < b.length) s += String.fromCharCode(((c & 0x1f) << 6) | (b[++i] & 0x3f));
    else if ((c & 0xf0) === 0xe0 && i + 2 < b.length) s += String.fromCharCode(((c & 0x0f) << 12) | ((b[++i] & 0x3f) << 6) | (b[++i] & 0x3f));
    else if ((c & 0xf8) === 0xf0 && i + 3 < b.length) {
      const u = (((c & 7) << 18) | ((b[++i] & 0x3f) << 12) | ((b[++i] & 0x3f) << 6) | (b[++i] & 0x3f)) - 0x10000;
      s += String.fromCharCode(0xd800 | (u >> 10), 0xdc00 | (u & 0x3ff));
    }
  }
  return s;
}
function __b64Enc(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0, n = (a << 16) | (b << 8) | c;
    out += __B64[(n >> 18) & 63] + __B64[(n >> 12) & 63] + (i + 1 < bytes.length ? __B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? __B64[n & 63] : '=');
  }
  return out;
}
function __b64Dec(str) {
  const clean = String(str).replace(/[\s=]+/g, ''), out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = __B64.indexOf(clean[i]), b = __B64.indexOf(clean[i + 1] || 'A');
    const c = i + 2 < clean.length ? __B64.indexOf(clean[i + 2]) : -1, d = i + 3 < clean.length ? __B64.indexOf(clean[i + 3]) : -1;
    if (a < 0 || b < 0) break;
    out.push(((a << 2) | (b >> 4)) & 255);
    if (c >= 0) out.push((((b & 15) << 4) | (c >> 2)) & 255);
    if (d >= 0) out.push((((c & 3) << 6) | d) & 255);
  }
  return out;
}
globalThis.btoa = (s) => { const b = [], t = String(s); for (let i = 0; i < t.length; i++) b.push(t.charCodeAt(i) & 255); return __b64Enc(b); };
globalThis.atob = (s) => __b64Dec(s).map((x) => String.fromCharCode(x)).join('');
const __hexEnc = (b) => b.map((x) => (x & 255).toString(16).padStart(2, '0')).join('');
const __hexDec = (h) => { const c = String(h).replace(/\s+/g, ''), o = []; for (let i = 0; i + 1 < c.length; i += 2) o.push(parseInt(c.slice(i, i + 2), 16) & 255); return o; };
function __sha256Bytes(msg) {
  const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  let H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const m = msg.slice(), bitLen = m.length * 8; m.push(0x80); while ((m.length % 64) !== 56) m.push(0);
  const hi = Math.floor(bitLen / 0x100000000), lo = bitLen >>> 0;
  m.push((hi>>>24)&255,(hi>>>16)&255,(hi>>>8)&255,hi&255,(lo>>>24)&255,(lo>>>16)&255,(lo>>>8)&255,lo&255);
  const r = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < m.length; o += 64) {
    const w = new Array(64);
    for (let i = 0; i < 16; i++) w[i] = ((m[o+i*4]<<24)|(m[o+i*4+1]<<16)|(m[o+i*4+2]<<8)|m[o+i*4+3]) >>> 0;
    for (let i = 16; i < 64; i++) w[i] = (w[i-16]+(r(w[i-15],7)^r(w[i-15],18)^(w[i-15]>>>3))+w[i-7]+(r(w[i-2],17)^r(w[i-2],19)^(w[i-2]>>>10))) >>> 0;
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h+(r(e,6)^r(e,11)^r(e,25))+((e&f)^((~e)&g))+K[i]+w[i]) >>> 0;
      const t2 = ((r(a,2)^r(a,13)^r(a,22))+((a&b)^(a&c)^(b&c))) >>> 0;
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
    }
    H = [H[0]+a, H[1]+b, H[2]+c, H[3]+d, H[4]+e, H[5]+f, H[6]+g, H[7]+h].map((x) => x >>> 0);
  }
  const out = []; for (const x of H) out.push((x>>>24)&255,(x>>>16)&255,(x>>>8)&255,x&255); return out;
}
function __md5Bytes(msg) {
  const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);
  const m = msg.slice(), bitLen = m.length * 8; m.push(0x80); while ((m.length % 64) !== 56) m.push(0);
  const lo = bitLen >>> 0, hi = Math.floor(bitLen / 0x100000000) >>> 0;
  m.push(lo&255,(lo>>>8)&255,(lo>>>16)&255,(lo>>>24)&255,hi&255,(hi>>>8)&255,(hi>>>16)&255,(hi>>>24)&255);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < m.length; o += 64) {
    const M = new Array(16);
    for (let i = 0; i < 16; i++) M[i] = (m[o+i*4]|(m[o+i*4+1]<<8)|(m[o+i*4+2]<<16)|(m[o+i*4+3]<<24)) >>> 0;
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      const F = i<16 ? ((B&C)|((~B)&D)) : i<32 ? ((D&B)|((~D)&C)) : i<48 ? (B^C^D) : (C^(B|(~D)));
      const g = i<16 ? i : i<32 ? (5*i+1)%16 : i<48 ? (3*i+5)%16 : (7*i)%16;
      const t = (F + A + K[i] + M[g]) >>> 0;
      A = D; D = C; C = B; B = (B + (((t << S[i]) | (t >>> (32 - S[i]))) >>> 0)) >>> 0;
    }
    a0=(a0+A)>>>0; b0=(b0+B)>>>0; c0=(c0+C)>>>0; d0=(d0+D)>>>0;
  }
  const out = []; for (const x of [a0, b0, c0, d0]) out.push(x&255,(x>>>8)&255,(x>>>16)&255,(x>>>24)&255); return out;
}
const __wa = (bytes) => ({ bytes, toString(enc) { return enc && typeof enc.stringify === 'function' ? enc.stringify(this) : __hexEnc(this.bytes); } });
const __tb = (v) => (v && Array.isArray(v.bytes) ? v.bytes.slice() : __utf8Bytes(v == null ? '' : v));
globalThis.CryptoJS = {
  enc: { Utf8: { parse: (s) => __wa(__utf8Bytes(s)), stringify: (w) => __bytesToUtf8(w.bytes || []) }, Hex: { parse: (h) => __wa(__hexDec(h)), stringify: (w) => __hexEnc(w.bytes || []) }, Base64: { parse: (b) => __wa(__b64Dec(b)), stringify: (w) => __b64Enc(w.bytes || []) } },
  SHA256: (v) => __wa(__sha256Bytes(__tb(v))), MD5: (v) => __wa(__md5Bytes(__tb(v))),
  HmacSHA256: (msg, key) => { let kb = __tb(key); if (kb.length > 64) kb = __sha256Bytes(kb); while (kb.length < 64) kb.push(0); return __wa(__sha256Bytes(kb.map((b) => b ^ 0x5c).concat(__sha256Bytes(kb.map((b) => b ^ 0x36).concat(__tb(msg)))))); },
};
globalThis.dayjs = function dayjs(input) {
  const d = input == null ? new Date() : (input instanceof Date ? new Date(input.getTime()) : new Date(input)), p = (n, w = 2) => String(n).padStart(w, '0');
  return {
    valueOf: () => d.getTime(), unix: () => Math.floor(d.getTime() / 1000), toISOString: () => d.toISOString(),
    add: (n, u) => { const ms = ({ ms:1, s:1e3, second:1e3, m:6e4, minute:6e4, h:36e5, hour:36e5, d:864e5, day:864e5 })[String(u || 'ms').replace(/s$/, '')] || 1; return dayjs(d.getTime() + Number(n) * ms); },
    subtract: (n, u) => dayjs(d).add(-Number(n), u),
    format: (fmt = 'YYYY-MM-DDTHH:mm:ss') => String(fmt).replace(/YYYY/g, String(d.getUTCFullYear())).replace(/MM/g, p(d.getUTCMonth() + 1)).replace(/DD/g, p(d.getUTCDate())).replace(/HH/g, p(d.getUTCHours())).replace(/mm/g, p(d.getUTCMinutes())).replace(/ss/g, p(d.getUTCSeconds())).replace(/SSS/g, p(d.getUTCMilliseconds(), 3)),
  };
};
globalThis._ = {
  get(obj, path, defVal) {
    if (obj == null) return defVal;
    const parts = Array.isArray(path) ? path : String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj; for (const k of parts) { if (cur == null || !(k in Object(cur))) return defVal; cur = cur[k]; }
    return cur === undefined ? defVal : cur;
  },
  uniq: (arr) => (Array.isArray(arr) ? Array.from(new Set(arr)) : []),
  camelCase: (s) => String(s || '').trim().split(/[^a-zA-Z0-9]+/).filter(Boolean).map((w, i) => { const l = w.toLowerCase(); return i === 0 ? l : l[0].toUpperCase() + l.slice(1); }).join(''),
  isEmpty: (v) => v == null || (typeof v === 'string' || Array.isArray(v) ? v.length === 0 : (typeof v === 'object' ? Object.keys(v).length === 0 : false)),
  pick: (obj, ...keys) => { const out = {}; if (!obj || typeof obj !== 'object') return out; const flat = keys.length === 1 && Array.isArray(keys[0]) ? keys[0] : keys.flat(); for (const k of flat) if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k]; return out; },
};
let __fSeq = 1;
globalThis.$faker = {
  uuid: () => { const h = (n) => Math.floor(Math.random() * (1 << (n * 4))).toString(16).padStart(n, '0'); return `${h(4)}${h(4)}-${h(4)}-4${h(3)}-${(8 + Math.floor(Math.random() * 4)).toString(16)}${h(3)}-${h(4)}${h(4)}${h(4)}`; },
  email: () => `user_${__fSeq++}_${Math.floor(Math.random() * 9000 + 1000)}@example.com`,
  fullName: () => { const f = ['Alex','Taylor','Jordan','Morgan','Casey','Riley'], l = ['Chen','Patel','Kim','Rivera','Brooks','Reed']; return `${f[(__fSeq++) % f.length]} ${l[__fSeq % l.length]}`; },
  int: (min = 0, max = 10000) => { const a = Math.ceil(Number(min)), b = Math.floor(Number(max)); return Math.floor(Math.random() * (b - a + 1)) + a; },
};
globalThis.faker = globalThis.$faker;
function __deepEq(a, b) {
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => __deepEq(v, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && __deepEq(a[k], b[k]));
}
function __expect(actual) {
  let neg = false;
  const chk = (ok, msg) => { if (neg ? ok : !ok) throw new Error(neg ? 'Expected not: ' + msg : msg); return api; };
  const api = {
    eql: (exp) => chk(__deepEq(actual, exp), `expected ${JSON.stringify(actual)} to deeply equal ${JSON.stringify(exp)}`),
    equal: (exp) => chk(actual === exp, `expected ${JSON.stringify(actual)} to equal ${JSON.stringify(exp)}`),
    equals: (exp) => api.equal(exp), eq: (exp) => api.equal(exp),
    a: (t) => { const tl = String(t).toLowerCase(); return chk(tl === 'array' ? Array.isArray(actual) : tl === 'null' ? actual === null : typeof actual === tl, `expected type ${tl}`); },
    an: (t) => api.a(t),
    include: (x) => { const m = typeof actual === 'string' ? actual.includes(String(x)) : Array.isArray(actual) ? actual.some((e) => __deepEq(e, x)) : (actual && typeof actual === 'object' ? (x && typeof x === 'object' ? Object.keys(x).every((k) => __deepEq(actual[k], x[k])) : Object.prototype.hasOwnProperty.call(actual, String(x))) : false); return chk(m, `expected value to include ${JSON.stringify(x)}`); },
    includes: (x) => api.include(x), contain: (x) => api.include(x), contains: (x) => api.include(x),
    property(k, val) { const has = actual != null && (typeof actual === 'object' || typeof actual === 'function') && (String(k) in Object(actual)); return arguments.length >= 2 ? chk(has && __deepEq(actual[k], val), `expected property ${k}=${JSON.stringify(val)}`) : chk(has, `expected property ${k}`); },
    above: (n) => chk(typeof actual === 'number' && actual > n, `expected ${actual} > ${n}`), gt: (n) => api.above(n), greaterThan: (n) => api.above(n),
    below: (n) => chk(typeof actual === 'number' && actual < n, `expected ${actual} < ${n}`), lt: (n) => api.below(n), lessThan: (n) => api.below(n),
    least: (n) => chk(typeof actual === 'number' && actual >= n, `expected ${actual} >= ${n}`), most: (n) => chk(typeof actual === 'number' && actual <= n, `expected ${actual} <= ${n}`),
    lengthOf: (n) => chk(actual != null && actual.length === n, `expected length ${n}`),
    match: (re) => chk((re instanceof RegExp ? re : new RegExp(String(re))).test(String(actual)), `expected match ${re}`),
  };
  for (const ch of ['to','be','been','is','that','which','and','has','have','with','at','of','same','but','does','still']) Object.defineProperty(api, ch, { get: () => api });
  Object.defineProperty(api, 'not', { get: () => { neg = !neg; return api; } });
  Object.defineProperty(api, 'true', { get: () => chk(actual === true, `expected ${JSON.stringify(actual)} to be true`) });
  Object.defineProperty(api, 'false', { get: () => chk(actual === false, `expected ${JSON.stringify(actual)} to be false`) });
  Object.defineProperty(api, 'ok', { get: () => chk(Boolean(actual), 'expected truthy value') });
  Object.defineProperty(api, 'exist', { get: () => chk(actual !== null && actual !== undefined, 'expected value to exist') });
  Object.defineProperty(api, 'null', { get: () => chk(actual === null, 'expected null') });
  Object.defineProperty(api, 'undefined', { get: () => chk(actual === undefined, 'expected undefined') });
  Object.defineProperty(api, 'empty', { get: () => chk(globalThis._.isEmpty(actual), 'expected empty value') });
  return api;
}
let __tests = [], __logs = [], __varDiffs = [], __envUpdates = {}, __nextReq = null;
const __fmtLog = (args) => args.map((a) => typeof a === 'string' ? a : (typeof a === 'object' && a !== null ? JSON.stringify(a) : String(a))).join(' ');
globalThis.console = { log: (...a) => __logs.push(__fmtLog(a)), info: (...a) => __logs.push(__fmtLog(a)), warn: (...a) => __logs.push('[warn] ' + __fmtLog(a)), error: (...a) => __logs.push('[error] ' + __fmtLog(a)) };
globalThis.__af_init = function (statusCode, respBody, headersJson, envObj) {
  __tests = []; __logs = []; __varDiffs = []; __envUpdates = {}; __nextReq = null;
  const env = Object.assign({}, envObj || {}), globals = {}, colVars = {}, localVars = {};
  const mkScope = (name, store, fallback) => ({
    get: (k) => { const key = String(k); return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : (fallback ? fallback(key) : undefined); },
    has: (k) => Object.prototype.hasOwnProperty.call(store, String(k)) || (fallback ? fallback(String(k)) !== undefined : false),
    set: (k, v) => { const key = String(k).trim(); if (!key) return; const before = Object.prototype.hasOwnProperty.call(store, key) ? String(store[key]) : null; const after = v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v)); store[key] = after; __envUpdates[key] = after; __varDiffs.push({ key, before, after, scope: name }); },
    unset: (k) => { const key = String(k).trim(); if (!key) return; const before = Object.prototype.hasOwnProperty.call(store, key) ? String(store[key]) : null; delete store[key]; delete __envUpdates[key]; __varDiffs.push({ key, before, after: null, scope: name }); },
    toObject: () => Object.assign({}, store),
  });
  const hdrList = [], hdrMap = {};
  try {
    const parsed = JSON.parse(headersJson || '{}');
    if (Array.isArray(parsed)) { for (const h of parsed) if (h && h.key) { hdrList.push({ key: String(h.key), value: String(h.value ?? '') }); hdrMap[String(h.key).toLowerCase()] = String(h.value ?? ''); } }
    else if (parsed && typeof parsed === 'object') { for (const [k, v] of Object.entries(parsed)) { hdrList.push({ key: k, value: String(v ?? '') }); hdrMap[k.toLowerCase()] = String(v ?? ''); } }
  } catch (_) {}
  const stMap = { 200:'OK',201:'Created',202:'Accepted',204:'No Content',301:'Moved Permanently',302:'Found',304:'Not Modified',400:'Bad Request',401:'Unauthorized',403:'Forbidden',404:'Not Found',409:'Conflict',429:'Too Many Requests',500:'Internal Server Error',502:'Bad Gateway',503:'Service Unavailable' };
  const setNext = (n) => { __nextReq = n == null ? null : String(n); };
  globalThis.pm = {
    environment: mkScope('environment', env, null), globals: mkScope('globals', globals, null),
    collectionVariables: mkScope('collectionVariables', colVars, null),
    variables: mkScope('variables', localVars, (k) => (k in colVars ? colVars[k] : (k in env ? env[k] : globals[k]))),
    response: {
      code: Number(statusCode || 0), status: stMap[statusCode] || String(statusCode || ''),
      text: () => String(respBody ?? ''), json: () => JSON.parse(String(respBody ?? '')),
      headers: { get: (k) => hdrMap[String(k || '').toLowerCase()], has: (k) => Object.prototype.hasOwnProperty.call(hdrMap, String(k || '').toLowerCase()), all: () => hdrList.slice(), toObject: () => Object.assign({}, hdrMap) },
      to: { have: { status: (n) => { if (Number(statusCode) !== Number(n)) throw new Error(`Expected status ${n}, got ${statusCode}`); } } },
    },
    test: (name, fn) => { try { fn(); __tests.push([String(name), true, null]); } catch (e) { __tests.push([String(name), false, e && e.message ? String(e.message) : String(e)]); } },
    expect: __expect, execution: { setNextRequest: setNext },
  };
  globalThis.postman = { setNextRequest: setNext };
};
globalThis.__af_result_json = () => JSON.stringify({ tests: __tests, logs: __logs, env_updates: __envUpdates, next_request: __nextReq, var_diffs: __varDiffs });
"#;

fn js_safe_json(value: &str) -> String {
    value.replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")
}

fn parse_result_json(raw: &str, exec_error: Option<String>) -> JsExecResult {
    let mut out = JsExecResult { ok: exec_error.is_none(), error: exec_error, ..Default::default() };
    let Ok(val) = serde_json::from_str::<Value>(raw) else { return out; };
    if let Some(arr) = val.get("tests").and_then(Value::as_array) {
        for t in arr.iter().filter_map(Value::as_array) {
            out.tests.push((
                t.first().and_then(Value::as_str).unwrap_or("").to_string(),
                t.get(1).and_then(Value::as_bool).unwrap_or(false),
                t.get(2).and_then(Value::as_str).map(str::to_string),
            ));
        }
    }
    if let Some(arr) = val.get("logs").and_then(Value::as_array) {
        out.logs = arr.iter().filter_map(Value::as_str).map(str::to_string).collect();
    }
    if let Some(obj) = val.get("env_updates").and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() { out.env_updates.insert(k.clone(), s.to_string()); }
        }
    }
    out.next_request = val.get("next_request").and_then(Value::as_str).map(str::to_string);
    if let Some(arr) = val.get("var_diffs").and_then(Value::as_array) {
        for item in arr {
            let key = item.get("key").and_then(Value::as_str).unwrap_or("").to_string();
            if key.is_empty() { continue; }
            out.var_diffs.push(JsVarDiff {
                key,
                before: item.get("before").and_then(Value::as_str).map(str::to_string),
                after: item.get("after").and_then(Value::as_str).map(str::to_string),
                scope: item.get("scope").and_then(Value::as_str).unwrap_or("environment").to_string(),
            });
        }
    }
    out
}

/// Runs an ES2023 script inside a sandboxed engine context with loop and recursion protection.
pub fn run_cli_es_script(
    script: &str,
    response_status: u16,
    response_body: &str,
    response_headers_json: &str,
    env_vars: &HashMap<String, String>,
) -> JsExecResult {
    if script.trim().is_empty() {
        return JsExecResult { ok: true, ..Default::default() };
    }
    let mut ctx = Context::default();
    if let Err(e) = ctx.eval(Source::from_bytes(JS_PRELUDE.as_bytes())) {
        return JsExecResult { ok: false, error: Some(format!("prelude init failed: {e}")), ..Default::default() };
    }
    let body_lit = js_safe_json(&serde_json::to_string(response_body).unwrap_or_else(|_| "\"\"".to_string()));
    let hdr_lit = js_safe_json(&serde_json::to_string(response_headers_json).unwrap_or_else(|_| "\"{}\"".to_string()));
    let env_lit = js_safe_json(&serde_json::to_string(env_vars).unwrap_or_else(|_| "{}".to_string()));
    let init_call = format!("__af_init({response_status}, {body_lit}, {hdr_lit}, {env_lit});");
    if let Err(e) = ctx.eval(Source::from_bytes(init_call.as_bytes())) {
        return JsExecResult { ok: false, error: Some(format!("context init failed: {e}")), ..Default::default() };
    }
    ctx.runtime_limits_mut().set_loop_iteration_limit(100_000);
    ctx.runtime_limits_mut().set_recursion_limit(128);

    let exec_err = ctx.eval(Source::from_bytes(script.as_bytes())).err().map(|e| e.to_string());
    let raw_json = ctx
        .eval(Source::from_bytes(b"__af_result_json()"))
        .ok()
        .and_then(|v| v.to_string(&mut ctx).ok())
        .map(|s| s.to_std_string_escaped())
        .unwrap_or_default();
    parse_result_json(&raw_json, exec_err)
}

#[cfg(test)]
#[path = "cli_js_engine_tests.rs"]
mod tests;
