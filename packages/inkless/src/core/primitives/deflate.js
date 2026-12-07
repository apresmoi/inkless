// @ts-check
// Browser-safe RFC 1951 raw DEFLATE with a 1024-byte sliding window (windowBits=10)
// plus a big-endian Adler-32 trailer. Matches the PeriPage / Jadens 1F 00 raster
// format (zlib windowBits=10 with the 2-byte zlib header stripped), so the
// printer MCU's small inflate ring buffer never overflows.

const MAX_DIST = 1024; // 1 << 10: strictly windowBits = 10
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const HASH_BITS = 13;
const HASH_SIZE = 1 << HASH_BITS;
const HASH_MASK = HASH_SIZE - 1;
const MAX_CHAIN = 16;

// RFC 1951 length codes 257..285
const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];

// RFC 1951 distance codes 0..19 (covers distances 1..1024)
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8,
];

/** Reverse the bottom `bits` bits of `code` (Huffman codes go MSB-first in the LSB-first bitstream). */
function reverseBits(code, bits) {
  let out = 0;
  for (let i = 0; i < bits; i++) {
    out = (out << 1) | (code & 1);
    code >>>= 1;
  }
  return out;
}

// Precomputed RFC 1951 Fixed Huffman literal/length table (symbols 0..287)
const FIX_LIT_CODE = new Uint16Array(288);
const FIX_LIT_BITS = new Uint8Array(288);
for (let s = 0; s <= 143; s++) { FIX_LIT_BITS[s] = 8; FIX_LIT_CODE[s] = reverseBits(0x30 + s, 8); }
for (let s = 144; s <= 255; s++) { FIX_LIT_BITS[s] = 9; FIX_LIT_CODE[s] = reverseBits(0x190 + (s - 144), 9); }
for (let s = 256; s <= 279; s++) { FIX_LIT_BITS[s] = 7; FIX_LIT_CODE[s] = reverseBits(s - 256, 7); }
for (let s = 280; s <= 287; s++) { FIX_LIT_BITS[s] = 8; FIX_LIT_CODE[s] = reverseBits(0xc0 + (s - 280), 8); }

// Precomputed 5-bit fixed distance codes (0..19)
const FIX_DIST_CODE = new Uint8Array(20);
for (let d = 0; d < 20; d++) FIX_DIST_CODE[d] = reverseBits(d, 5);

/** Lookup tables for length (3..258) and distance (1..1024). */
const LEN_TO_IDX = new Uint8Array(259);
for (let i = 0; i < LEN_BASE.length; i++) {
  const end = i + 1 < LEN_BASE.length ? LEN_BASE[i + 1] - 1 : 258;
  for (let l = LEN_BASE[i]; l <= end; l++) LEN_TO_IDX[l] = i;
}
const DIST_TO_IDX = new Uint8Array(MAX_DIST + 1);
for (let i = 0; i < DIST_BASE.length; i++) {
  const end = i + 1 < DIST_BASE.length ? DIST_BASE[i + 1] - 1 : MAX_DIST;
  for (let d = DIST_BASE[i]; d <= end; d++) DIST_TO_IDX[d] = i;
}

/** Standard Adler-32 checksum (unsigned 32-bit). @param {Uint8Array} bytes */
export function adler32(bytes) {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length;) {
    // Modulo 65521 deferred in chunks of 5552 bytes without overflowing 32-bit int.
    const end = Math.min(bytes.length, i + 5552);
    for (; i < end; i++) {
      s1 += bytes[i];
      s2 += s1;
    }
    s1 %= 65521;
    s2 %= 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

/** Uncompressed RFC 1951 stored blocks fallback (never grows more than 5 bytes per 65535). */
function storedDeflate(bytes) {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(bytes.length + blocks * 5);
  let at = 0;
  for (let off = 0, b = 0; b < blocks; b++, off += 65535) {
    const len = Math.min(65535, bytes.length - off);
    const nlen = ~len & 0xffff;
    out[at++] = b === blocks - 1 ? 0x01 : 0x00;
    out[at++] = len & 0xff;
    out[at++] = len >> 8;
    out[at++] = nlen & 0xff;
    out[at++] = nlen >> 8;
    if (len) out.set(bytes.subarray(off, off + len), at);
    at += len;
  }
  return out;
}

/**
 * Raw RFC 1951 DEFLATE (max distance 1024, i.e. windowBits=10) followed by
 * the 4-byte big-endian Adler-32 trailer of `bytes`.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function deflateWindow10(bytes) {
  const n = bytes.length;
  let buf = new Uint8Array(Math.max(64, n + (n >> 3) + 32));
  let pos = 0;
  let bitBuf = 0;
  let bitLen = 0;

  const ensure = (extra) => {
    if (pos + extra <= buf.length) return;
    const next = new Uint8Array(Math.max(buf.length * 2, pos + extra + 64));
    next.set(buf.subarray(0, pos));
    buf = next;
  };
  const putBits = (val, bits) => {
    bitBuf |= val << bitLen;
    bitLen += bits;
    while (bitLen >= 8) {
      ensure(1);
      buf[pos++] = bitBuf & 0xff;
      bitBuf >>>= 8;
      bitLen -= 8;
    }
  };

  // Single final block, Fixed Huffman (BFINAL=1, BTYPE=01 -> 0b011)
  putBits(0x03, 3);

  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const hashAt = (i) => ((bytes[i] << 10) ^ (bytes[i + 1] << 5) ^ bytes[i + 2]) & HASH_MASK;
  const insert = (i) => {
    const h = hashAt(i);
    prev[i] = head[h];
    head[h] = i;
  };

  let i = 0;
  while (i < n) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + MIN_MATCH <= n) {
      const h = hashAt(i);
      let cand = head[h];
      const limit = Math.max(0, i - MAX_DIST);
      const maxLen = Math.min(MAX_MATCH, n - i);
      let steps = MAX_CHAIN;
      while (cand >= limit && steps-- > 0) {
        if (bytes[cand + bestLen] === bytes[i + bestLen] && bytes[cand] === bytes[i]) {
          let l = 1;
          while (l < maxLen && bytes[cand + l] === bytes[i + l]) l++;
          if (l > bestLen) {
            bestLen = l;
            bestDist = i - cand;
            if (bestLen === maxLen) break;
          }
        }
        cand = prev[cand];
      }
      prev[i] = head[h];
      head[h] = i;
    }

    if (bestLen >= MIN_MATCH) {
      const li = LEN_TO_IDX[bestLen];
      const sym = 257 + li;
      putBits(FIX_LIT_CODE[sym], FIX_LIT_BITS[sym]);
      if (LEN_EXTRA[li]) putBits(bestLen - LEN_BASE[li], LEN_EXTRA[li]);
      const di = DIST_TO_IDX[bestDist];
      putBits(FIX_DIST_CODE[di], 5);
      if (DIST_EXTRA[di]) putBits(bestDist - DIST_BASE[di], DIST_EXTRA[di]);
      // Index intermediate positions for good compression on repeating bitmap rows
      const end = Math.min(i + bestLen, n - MIN_MATCH + 1);
      for (let k = i + 1; k < end; k++) insert(k);
      i += bestLen;
    } else {
      const lit = bytes[i++];
      putBits(FIX_LIT_CODE[lit], FIX_LIT_BITS[lit]);
    }
  }

  // End-of-block symbol 256
  putBits(FIX_LIT_CODE[256], FIX_LIT_BITS[256]);
  if (bitLen > 0) {
    ensure(1);
    buf[pos++] = bitBuf & 0xff;
  }

  const storedSize = n + Math.max(1, Math.ceil(n / 65535)) * 5;
  const raw = pos <= storedSize ? buf.subarray(0, pos) : storedDeflate(bytes);
  const checksum = adler32(bytes);
  const out = new Uint8Array(raw.length + 4);
  out.set(raw);
  out[raw.length] = (checksum >>> 24) & 0xff;
  out[raw.length + 1] = (checksum >>> 16) & 0xff;
  out[raw.length + 2] = (checksum >>> 8) & 0xff;
  out[raw.length + 3] = checksum & 0xff;
  return out;
}
