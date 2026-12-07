// @ts-check
// Grayscale image -> 1-bit according to an ImageFilter. OWNER: design builder.
import { adjustGray, dither } from "../primitives/index.js";

/** Grow 1-bits so a one-dot line becomes `thickness` dots wide (square, separable). */
function thicken(bits, width, height, thickness) {
  if (thickness <= 1) return bits;
  const before = Math.floor((thickness - 1) / 2);
  const after = thickness - 1 - before;
  const pass = (src, horizontal) => {
    const out = new Uint8Array(src.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (!src[y * width + x]) continue;
        for (let d = -before; d <= after; d++) {
          const xx = horizontal ? x + d : x;
          const yy = horizontal ? y : y + d;
          if (xx >= 0 && xx < width && yy >= 0 && yy < height) out[yy * width + xx] = 1;
        }
      }
    }
    return out;
  };
  return pass(pass(bits, true), false);
}

/** Sobel gradient magnitude divided by 4, so a full black/white step reads 255. */
function sobel(gray, width, height) {
  const at = (x, y) => gray[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      out[y * width + x] = Math.hypot(gx, gy) / 4;
    }
  }
  return out;
}

/** Black dots that touch white: the boundary of every filled shape, one dot wide. */
function boundary(mask, width, height) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i]) continue;
      if ((x > 0 && !mask[i - 1]) || (x < width - 1 && !mask[i + 1]) || (y > 0 && !mask[i - width]) || (y < height - 1 && !mask[i + width])) out[i] = 1;
    }
  }
  return out;
}

/** Round dots on a square grid; each dot's area follows how dark its cell is. */
function halftone(gray, width, height, cell) {
  const bits = new Uint8Array(width * height);
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.floor(cx * cell);
      const y0 = Math.floor(cy * cell);
      const x1 = Math.min(width, Math.max(x0 + 1, Math.floor((cx + 1) * cell)));
      const y1 = Math.min(height, Math.max(y0 + 1, Math.floor((cy + 1) * cell)));
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += gray[y * width + x];
      const darkness = 1 - sum / ((x1 - x0) * (y1 - y0) * 255);
      // Area matches darkness up to touching dots, then the dot grows to cover the corners.
      const radius = darkness <= Math.PI / 4
        ? cell * Math.sqrt(darkness / Math.PI)
        : cell * (0.5 + (darkness - Math.PI / 4) / (1 - Math.PI / 4) * (Math.SQRT1_2 - 0.5));
      if (radius <= 0.3) continue;
      const mx = (cx + 0.5) * cell;
      const my = (cy + 0.5) * cell;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) if (Math.hypot(x + 0.5 - mx, y + 0.5 - my) <= radius) bits[y * width + x] = 1;
      }
    }
  }
  return bits;
}

/**
 * @param {Float32Array} gray 0..255, row-major
 * @param {number} width
 * @param {number} height
 * @param {import("./schema.js").ImageFilter} filter
 * @returns {Uint8Array} bits, 1 = black
 */
export function applyFilter(gray, width, height, filter) {
  const { mode, style = "floyd", level = 128, lineMm = 0.25, cellMm = 1 } = filter;
  const adjusted = adjustGray(gray, filter);
  const lineDots = Math.max(1, Math.round(lineMm * 8));
  switch (mode) {
    case "dither": return dither(adjusted, width, height, style, level);
    case "threshold": return dither(adjusted, width, height, "threshold", level);
    case "edges": {
      const magnitude = sobel(adjusted, width, height);
      const edge = Uint8Array.from(magnitude, (m) => (m > level / 4 ? 1 : 0));
      return thicken(edge, width, height, lineDots - 1);
    }
    case "outline":
      return thicken(boundary(dither(adjusted, width, height, "threshold", level), width, height), width, height, lineDots);
    case "halftone": return halftone(adjusted, width, height, Math.max(2, cellMm * 8));
    default: throw new Error(`unknown filter mode ${mode}; use ${FILTER_MODES.join(", ")}`);
  }
}

export const FILTER_MODES = ["dither", "threshold", "edges", "outline", "halftone"];
