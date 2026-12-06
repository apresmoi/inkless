// @ts-check
// Compact URL codec for 3D build documents (?k=1.<base64url>).
// Strips defaults, shortens keys, applies byte-level LZSS, and encodes as
// base64url with zero percent-encoding. Still decodes legacy raw JSON (?k={...}).
import { normalizeBuild } from "./build.js";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_IDX = (() => {
  const m = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) m[B64.charCodeAt(i)] = i;
  return m;
})();
const MAX_DECODE_BYTES = 256 * 1024;
const PREFIX = "1.";

const KINDS = { box: "b", cylinder: "c", sphere: "p", extrude: "e", revolve: "r", group: "g" };
const KIND_FROM = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [v, k]));
const OPS = { cut: "c", keep: "k" };
const OP_FROM = { c: "cut", k: "keep" };
const PROFILES = { rect: "r", circle: "c", polygon: "p", star: "s", points: "t" };
const PROFILE_FROM = Object.fromEntries(Object.entries(PROFILES).map(([k, v]) => [v, k]));

const enc = new TextEncoder();
const dec = new TextDecoder();
const r3 = (n) => Math.round(n * 1000) / 1000;
const isZero3 = (v) => !v || (v[0] === 0 && v[1] === 0 && v[2] === 0);

/** @param {Uint8Array} bytes */
function toB64u(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += B64[n & 63];
  }
  return out;
}

/** @param {string} text @returns {Uint8Array | null} */
function fromB64u(text) {
  if (!text || text.length % 4 === 1) return null;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c0 = text.charCodeAt(i), c1 = text.charCodeAt(i + 1);
    const v0 = c0 < 128 ? B64_IDX[c0] : -1, v1 = c1 < 128 ? B64_IDX[c1] : -1;
    if (v0 < 0 || v1 < 0) return null;
    const has2 = i + 2 < text.length, has3 = i + 3 < text.length;
    const c2 = has2 ? text.charCodeAt(i + 2) : 65, c3 = has3 ? text.charCodeAt(i + 3) : 65;
    const v2 = c2 < 128 ? B64_IDX[c2] : -1, v3 = c3 < 128 ? B64_IDX[c3] : -1;
    if (v2 < 0 || v3 < 0) return null;
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[o++] = (n >> 16) & 255;
    if (has2) out[o++] = (n >> 8) & 255;
    if (has3) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}

/** Byte-level LZSS: 1 flag byte per 8 tokens; matches use 2 bytes (dist 1..4095, len 3..18). @param {Uint8Array} src */
function lzPack(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const flagPos = out.length;
    out.push(0);
    let flags = 0;
    for (let bit = 0; bit < 8 && i < src.length; bit++) {
      let bestLen = 0, bestDist = 0;
      const start = Math.max(0, i - 4095), maxLen = Math.min(18, src.length - i);
      if (maxLen >= 3) {
        const b0 = src[i], b1 = src[i + 1], b2 = src[i + 2];
        for (let p = i - 1; p >= start; p--) {
          if (src[p] !== b0 || src[p + 1] !== b1 || src[p + 2] !== b2) continue;
          let l = 3;
          while (l < maxLen && src[p + l] === src[i + l]) l++;
          if (l > bestLen) {
            bestLen = l;
            bestDist = i - p;
            if (l === maxLen) break;
          }
        }
      }
      if (bestLen >= 3) {
        flags |= 1 << bit;
        const d = bestDist - 1;
        out.push(((d >> 8) << 4) | (bestLen - 3), d & 255);
        i += bestLen;
      } else {
        out.push(src[i++]);
      }
    }
    out[flagPos] = flags;
  }
  return Uint8Array.from(out);
}

/** @param {Uint8Array} src @returns {Uint8Array | null} */
function lzUnpack(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const flags = src[i++];
    for (let bit = 0; bit < 8 && i < src.length; bit++) {
      if ((flags & (1 << bit)) === 0) {
        out.push(src[i++]);
      } else {
        if (i + 1 >= src.length) return null;
        const b0 = src[i++], b1 = src[i++];
        const dist = (((b0 >> 4) << 8) | b1) + 1, len = (b0 & 15) + 3;
        if (dist > out.length || out.length + len > MAX_DECODE_BYTES) return null;
        for (let k = 0; k < len; k++) out.push(out[out.length - dist]);
      }
      if (out.length > MAX_DECODE_BYTES) return null;
    }
  }
  return Uint8Array.from(out);
}

/** @param {any} p */
function packProfile(p) {
  const out = { s: PROFILES[p.shape] ?? p.shape };
  if (p.size) out.z = p.size.map(r3);
  if (p.d !== undefined) out.d = r3(p.d);
  if (p.sides !== undefined) out.S = p.sides;
  if (p.points !== undefined) out.P = Array.isArray(p.points) ? p.points.map((pt) => pt.map(r3)) : p.points;
  if (p.inner !== undefined) out.I = r3(p.inner);
  return out;
}

/** @param {any} p */
function unpackProfile(p) {
  if (!p || typeof p !== "object") return p;
  const out = { shape: PROFILE_FROM[p.s] ?? p.s };
  if (p.z) out.size = p.z;
  if (p.d !== undefined) out.d = p.d;
  if (p.S !== undefined) out.sides = p.S;
  if (p.P !== undefined) out.points = p.P;
  if (p.I !== undefined) out.inner = p.I;
  return out;
}

/** @param {any} s */
function packShape(s) {
  const out = { k: KINDS[s.kind] ?? s.kind };
  if (s.name) out.n = s.name;
  if (s.op && s.op !== "add") out.o = OPS[s.op] ?? s.op;
  if (!isZero3(s.at)) out.a = s.at.map(r3);
  if (!isZero3(s.turn)) out.t = s.turn.map(r3);
  if (s.mirror?.length) out.m = s.mirror;
  if (s.hidden) out.h = 1;
  if (s.size) out.z = s.size.map(r3);
  if (s.d !== undefined) out.d = r3(s.d);
  if (s.h !== undefined) out.H = r3(s.h);
  if (s.top !== undefined) out.T = r3(s.top);
  if (s.sides !== undefined) out.S = s.sides;
  if (s.profile) out.p = packProfile(s.profile);
  if (s.from) out.f = s.from;
  if (s.twist) out.w = r3(s.twist);
  if (s.scale !== undefined) out.x = r3(s.scale);
  if (s.r) out.R = r3(s.r);
  if (s.angle !== undefined) out.A = r3(s.angle);
  if (s.kind === "group") out.s = (s.shapes ?? []).map(packShape);
  return out;
}

/** @param {any} s */
function unpackShape(s) {
  if (!s || typeof s !== "object") return s;
  const out = { kind: KIND_FROM[s.k] ?? s.k };
  if (s.n) out.name = s.n;
  if (s.o) out.op = OP_FROM[s.o] ?? s.o;
  if (s.a) out.at = s.a;
  if (s.t) out.turn = s.t;
  if (s.m) out.mirror = s.m;
  if (s.h) out.hidden = true;
  if (s.z) out.size = s.z;
  if (s.d !== undefined) out.d = s.d;
  if (s.H !== undefined) out.h = s.H;
  if (s.T !== undefined) out.top = s.T;
  if (s.S !== undefined) out.sides = s.S;
  if (s.p) out.profile = unpackProfile(s.p);
  if (s.f) out.from = s.f;
  if (s.w !== undefined) out.twist = s.w;
  if (s.x !== undefined) out.scale = s.x;
  if (s.R !== undefined) out.r = s.R;
  if (s.A !== undefined) out.angle = s.A;
  if (out.kind === "group") out.shapes = (Array.isArray(s.s) ? s.s : []).map(unpackShape);
  return out;
}

/**
 * Encode a build document as a compact URL-safe token (?k=1.<base64url>).
 * @param {import("./build.js").BuildDoc} doc @returns {string}
 */
export function encodeBuild(doc) {
  const packed = normalizeBuild(doc).shapes.map(packShape);
  return PREFIX + toB64u(lzPack(enc.encode(JSON.stringify(packed))));
}

/**
 * Decode a ?k= token (compact "1.<base64url>" or legacy raw JSON) into a BuildDoc.
 * Returns null if the token is empty or malformed.
 * @param {string | null | undefined} text @returns {import("./build.js").BuildDoc | null}
 */
export function decodeBuild(text) {
  if (!text || typeof text !== "string") return null;
  try {
    if (text.startsWith(PREFIX)) {
      const bytes = fromB64u(text.slice(PREFIX.length));
      if (!bytes) return null;
      const raw = lzUnpack(bytes);
      if (!raw) return null;
      const shapes = JSON.parse(dec.decode(raw));
      return Array.isArray(shapes) ? normalizeBuild({ shapes: shapes.map(unpackShape) }) : null;
    }
    if (text.trimStart().startsWith("{")) {
      const parsed = JSON.parse(text);
      return parsed && Array.isArray(parsed.shapes) ? normalizeBuild(parsed) : null;
    }
    return null;
  } catch {
    return null;
  }
}
