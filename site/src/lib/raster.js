// Image -> 1-bit 384-wide raster. No DOM event wiring here — callers own the
// <input>/drag-drop/button plumbing and just pass this module pixels.

export const PRINT_WIDTH = 384;
export const BYTES_PER_ROW = PRINT_WIDTH / 8; // 48, fixed by the printhead

export async function loadImageBitmap(file) {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(file);
  }
  // Safari-class fallback: decode via <img> instead of createImageBitmap.
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function drawScaledToWidth(source, canvas, width = PRINT_WIDTH) {
  const sw = source.width ?? source.naturalWidth;
  const sh = source.height ?? source.naturalHeight;
  if (!sw || !sh) throw new Error("raster: source image has no dimensions");
  const height = Math.max(1, Math.round((sh / sw) * width));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  return { width, height };
}

export function getGrayscale(canvas) {
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  const { data } = ctx.getImageData(0, 0, width, height);
  return imageDataToGrayscale(data, width, height);
}

export function imageDataToGrayscale(rgba, width, height) {
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    // ITU-R BT.601 luma — matches the perceived-brightness weighting used
    // for the calibration chart in the Swift CLI's raster path.
    gray[p] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  }
  return gray;
}

// 1 = black. Plain threshold: fast, crisp edges, no diffusion artifacts —
// good for line art / already-high-contrast source images.
export function thresholdBits(gray, width, height, level = 128) {
  const bits = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) bits[i] = gray[i] < level ? 1 : 0;
  return bits;
}

// Floyd–Steinberg error diffusion. Operates on a copy so the caller's
// grayscale buffer is left untouched for re-dithering at a new threshold.
export function floydSteinbergBits(gray, width, height, level = 128) {
  const buf = Float32Array.from(gray);
  const bits = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const old = buf[i];
      const black = old < level;
      bits[i] = black ? 1 : 0;
      const error = old - (black ? 0 : 255);
      if (x + 1 < width) buf[i + 1] += (error * 7) / 16;
      if (y + 1 < height) {
        if (x > 0) buf[i + width - 1] += (error * 3) / 16;
        buf[i + width] += (error * 5) / 16;
        if (x + 1 < width) buf[i + width + 1] += (error * 1) / 16;
      }
    }
  }
  return bits;
}

export function ditherBits(gray, width, height, method = "threshold", level = 128) {
  return method === "floyd-steinberg"
    ? floydSteinbergBits(gray, width, height, level)
    : thresholdBits(gray, width, height, level);
}

// Flips a dithered 1-bit array (1 = black), independent of tspl.js's
// invertBits — that one flips PACKED bytes at print time to match the
// printer's burn/skip polarity; this one flips the per-pixel PREVIEW/PRINT
// SOURCE so a design meant to read as light-on-dark still burns the dots
// the user actually wants, before either packing or polarity ever enter it.
export function invertDitherBits(bits) {
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = bits[i] ? 0 : 1;
  return out;
}

// Renders the 1-bit result back onto a canvas for the preview stage —
// black-on-white, independent of the printer's own burn/skip polarity.
export function renderBitsPreview(bits, width, height, canvas) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const img = ctx.createImageData(width, height);
  for (let i = 0; i < bits.length; i++) {
    const v = bits[i] ? 0 : 255;
    const o = i * 4;
    img.data[o] = v;
    img.data[o + 1] = v;
    img.data[o + 2] = v;
    img.data[o + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

// Pure geometry for renderAsciiArt, split out so it's unit-testable without a
// canvas: `width` must land EXACTLY on `targetWidth` (384 dots, the printhead's
// fixed physical width), not merely close to it. An integer cell width via
// floor(targetWidth/cols) — the previous approach — loses the remainder
// (e.g. cols=137 -> cellWidth=2 -> width=274, not 384), and that short width
// then flows into `packRowsMsb`/`buildJob` downstream, whose byte-length
// check (`packedBytes.length !== bytesPerRow * heightDots`, tspl.js) assumes
// the FIXED 48-byte/row printhead width — a live 3D/word-art scene or gallery
// sticker whose column count doesn't divide 384 evenly would throw at print
// time. A fractional cell width keeps the canvas exactly `targetWidth` wide
// (canvas fillText/font-size accept fractional px fine) while still scaling
// height proportionally.
export function asciiArtDimensions(art, targetWidth = PRINT_WIDTH) {
  const lines = art.replace(/\s+$/, "").split("\n");
  const cols = Math.max(1, ...lines.map((line) => line.length));
  const cellWidth = targetWidth / cols;
  const width = targetWidth;
  const height = Math.max(1, Math.round(cellWidth * lines.length));
  return { lines, cols, cellWidth, width, height };
}

// Renders monospace ASCII art onto a canvas as black-on-white glyphs, scaled
// so its widest line exactly fills `targetWidth` — the same shape a loaded
// image leaves behind (canvas ready for getGrayscale), so a gallery preset,
// a live 3D/word-art scene, and a dropped photo all share one dither/print
// pipeline downstream, always at the printer's fixed dot width.
export function renderAsciiArt(art, canvas, targetWidth = PRINT_WIDTH) {
  const { lines, cellWidth, width, height } = asciiArtDimensions(art, targetWidth);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.font = `${cellWidth}px ui-monospace, "JetBrains Mono", "SF Mono", Menlo, monospace`;
  ctx.textBaseline = "top";
  lines.forEach((line, row) => {
    for (let col = 0; col < line.length; col++) {
      if (line[col] !== " ") ctx.fillText(line[col], col * cellWidth, row * cellWidth);
    }
  });
  return { width, height };
}

// Packs a 1-bit bit array (row-major, 1 = black) into MSB-first bytes,
// bytesPerRow = ceil(width / 8) — 48 at the fixed 384px print width.
export function packRowsMsb(bits, width, height) {
  const bytesPerRow = Math.ceil(width / 8);
  const out = new Uint8Array(bytesPerRow * height);
  for (let y = 0; y < height; y++) {
    const rowBase = y * bytesPerRow;
    const bitBase = y * width;
    for (let x = 0; x < width; x++) {
      if (!bits[bitBase + x]) continue;
      out[rowBase + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}
