// @ts-check
// Pure 1-bit raster helpers shared by the CLI, the console and the website.
// A "bits" array is row-major, one byte per dot, 1 = black.

export const DEFAULT_LUMA_WEIGHTS = { r: 0.299, g: 0.587, b: 0.114 };

/** RGBA (alpha composited over white) to 0..255 gray. */
export function rgbaToGray(rgba, width, height, weights = DEFAULT_LUMA_WEIGHTS) {
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    const a = rgba[i + 3] / 255;
    const v = weights.r * rgba[i] + weights.g * rgba[i + 1] + weights.b * rgba[i + 2];
    const over = v * a + 255 * (1 - a);
    gray[p] = over < 0 ? 0 : over > 255 ? 255 : over;
  }
  return gray;
}

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** brightness -> contrast -> gamma -> invert; all no-ops at their defaults. */
export function adjustGray(gray, { brightness = 0, contrast = 0, gamma = 1, invert = false } = {}) {
  const factor = (259 * (contrast + 255)) / (255 * (259 - contrast));
  const inv = gamma > 0 ? 1 / gamma : 1;
  const out = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    let v = clamp(gray[i] + brightness);
    v = clamp(factor * (v - 128) + 128);
    v = clamp(255 * Math.pow(v / 255, inv));
    out[i] = invert ? 255 - v : v;
  }
  return out;
}

function threshold(gray, width, height, level) {
  const bits = new Uint8Array(width * height);
  for (let i = 0; i < bits.length; i++) bits[i] = gray[i] < level ? 1 : 0;
  return bits;
}

/** Error diffusion with a kernel of [dx, dy, weight] taps. */
function diffuse(gray, width, height, level, kernel, divisor) {
  const buf = Float32Array.from(gray);
  const bits = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const black = buf[i] < level;
      bits[i] = black ? 1 : 0;
      const error = (buf[i] - (black ? 0 : 255)) / divisor;
      for (const [dx, dy, w] of kernel) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && xx < width && yy < height) buf[yy * width + xx] += error * w;
      }
    }
  }
  return bits;
}

const FLOYD = [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]];
// Atkinson spreads only 6/8 of the error: crisper, lighter shadows on thermal paper.
const ATKINSON = [[1, 0, 1], [2, 0, 1], [-1, 1, 1], [0, 1, 1], [1, 1, 1], [0, 2, 1]];
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function ordered(gray, width, height, level) {
  const bits = new Uint8Array(width * height);
  const shift = level - 128;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16) * 255 + shift;
      bits[y * width + x] = gray[y * width + x] < t ? 1 : 0;
    }
  }
  return bits;
}

export const DITHER_STYLES = ["threshold", "floyd", "atkinson", "ordered"];

/** @param {"threshold"|"floyd"|"atkinson"|"ordered"} style */
export function dither(gray, width, height, style = "floyd", level = 128) {
  switch (style) {
    case "threshold": return threshold(gray, width, height, level);
    case "floyd": return diffuse(gray, width, height, level, FLOYD, 16);
    case "atkinson": return diffuse(gray, width, height, level, ATKINSON, 8);
    case "ordered": return ordered(gray, width, height, level);
    default: throw new Error(`unknown style ${style}; use ${DITHER_STYLES.join(", ")}`);
  }
}

export function invertBits(bits) {
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = bits[i] ? 0 : 1;
  return out;
}

export function countInk(bits) {
  let n = 0;
  for (let i = 0; i < bits.length; i++) n += bits[i];
  return n;
}

/** MSB-first rows, ceil(width / 8) bytes each. */
export function packRows(bits, width, height) {
  const bytesPerRow = Math.ceil(width / 8);
  const out = new Uint8Array(bytesPerRow * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (bits[y * width + x]) out[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

export function unpackRows(packed, width, height) {
  const bytesPerRow = Math.ceil(width / 8);
  const bits = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      bits[y * width + x] = (packed[y * bytesPerRow + (x >> 3)] >> (7 - (x & 7))) & 1;
    }
  }
  return bits;
}

/** Binary PBM (P4), the simplest lossless 1-bit file. */
export function encodePbm(bits, width, height) {
  const header = new TextEncoder().encode(`P4\n${width} ${height}\n`);
  const body = packRows(bits, width, height);
  const out = new Uint8Array(header.length + body.length);
  out.set(header);
  out.set(body, header.length);
  return out;
}

export function decodePbm(bytes) {
  const text = new TextDecoder("latin1").decode(bytes.subarray(0, 64));
  const match = /^P4\s+(?:#.*\s+)*(\d+)\s+(\d+)\s/.exec(text);
  if (!match) throw new Error("not a binary PBM (P4) file");
  const width = Number(match[1]);
  const height = Number(match[2]);
  return { width, height, bits: unpackRows(bytes.subarray(match[0].length), width, height) };
}
