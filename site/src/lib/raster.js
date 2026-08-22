// Image -> 1-bit 384-wide raster. No DOM event wiring here — callers own the
// <input>/drag-drop/button plumbing and just pass this module pixels.

export const PRINT_WIDTH = 384;
export const BYTES_PER_ROW = PRINT_WIDTH / 8; // 48, fixed by the printhead

// The <pre class="glyph-output"> grid every glyphcss scene renders assumes a
// character cell TALLER than it is wide (packages/glyphcss's own
// `cellWidth = 50/cellAspect, cellHeight = 50` projection convention,
// AGENTS.md's documented default) — the browser's real monospace line-height
// restretches it back to true proportions on screen. renderAsciiArt below
// re-rasterizes captured `<pre>` TEXT with no such restretch unless told to,
// so every glyphcss-sourced caller (loadAsciiIntoStage, gallery stickers)
// must pass this. See renderAsciiArt's own doc for the diagnosis.
export const GLYPHCSS_CELL_ASPECT = 2;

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

// Rotate (quarter turns) + zoom/crop-or-pad a bitmap onto `canvas`, always
// landing at EXACTLY `targetWidth` px wide (the printer's fixed dot width —
// see asciiArtDimensions's doc for why that's non-negotiable everywhere in
// this module) regardless of `scalePercent`. `scalePercent` is a zoom around
// the natural fit-to-width size: 100 = plain fit (no crop, no pad, today's
// drawScaledToWidth behavior); >100 zooms in and center-crops the overflow;
// <100 zooms out and letterboxes the shortfall in white on both sides.
// Height is always free (only width is a hardware constant), so it's never
// cropped or padded — just whatever the rotated+scaled aspect produces.
export function drawAdjustedToWidth(source, canvas, options = {}) {
  const targetWidth = options.width ?? PRINT_WIDTH;
  const rotate = (((Math.round((options.rotate ?? 0) / 90) % 4) + 4) % 4);
  const scalePercent = options.scalePercent ?? 100;
  const sw = source.width ?? source.naturalWidth;
  const sh = source.height ?? source.naturalHeight;
  if (!sw || !sh) throw new Error("raster: source image has no dimensions");
  const rotatedW = rotate % 2 === 0 ? sw : sh;
  const rotatedH = rotate % 2 === 0 ? sh : sw;
  const scale = Math.max(0.25, Math.min(4, scalePercent / 100));
  const drawnW = Math.max(1, Math.round(targetWidth * scale));
  const drawnH = Math.max(1, Math.round((rotatedH / rotatedW) * drawnW));

  canvas.width = targetWidth;
  canvas.height = drawnH;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, targetWidth, drawnH);

  const dx = (targetWidth - drawnW) / 2; // negative => crop, positive => letterbox
  const imgDrawW = rotate % 2 === 0 ? drawnW : drawnH;
  const imgDrawH = rotate % 2 === 0 ? drawnH : drawnW;
  ctx.save();
  ctx.translate(dx + drawnW / 2, drawnH / 2);
  if (rotate) ctx.rotate((rotate * Math.PI) / 2);
  ctx.drawImage(source, -imgDrawW / 2, -imgDrawH / 2, imgDrawW, imgDrawH);
  ctx.restore();
  return { width: targetWidth, height: drawnH };
}

export function getGrayscale(canvas, weights) {
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  const { data } = ctx.getImageData(0, 0, width, height);
  return imageDataToGrayscale(data, width, height, weights);
}

// ITU-R BT.601 luma by default — matches the perceived-brightness weighting
// used for the calibration chart in the Swift CLI's raster path. `weights`
// (tint / channel weighting, Step 3's rail control) lets a caller re-weight
// R/G/B before the reduction — e.g. emphasizing the red channel makes red
// subjects read darker in the 1-bit result, which a fixed-weight reduction
// can never express. Default weights sum to 1 so output never exceeds 255;
// a non-default weight set can, so the result is always clamped.
export const DEFAULT_LUMA_WEIGHTS = { r: 0.299, g: 0.587, b: 0.114 };

export function imageDataToGrayscale(rgba, width, height, weights = DEFAULT_LUMA_WEIGHTS) {
  const { r, g, b } = weights;
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) {
    const v = r * rgba[i] + g * rgba[i + 1] + b * rgba[i + 2];
    gray[p] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return gray;
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// Pure, deterministic pre-dither adjustment chain (Step 3): brightness ->
// contrast -> gamma -> invert, in that fixed order, every stage clamped to
// 0..255 before the next reads it. All four are no-ops at their defaults
// (brightness 0, contrast 0, gamma 1, invert false), so the identity call
// `adjustGray(gray, {})` returns the input's values unchanged.
export function adjustGray(gray, options = {}) {
  const brightness = options.brightness ?? 0;
  const contrast = options.contrast ?? 0;
  const gamma = options.gamma ?? 1;
  const invert = options.invert ?? false;
  const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));
  const invGamma = gamma > 0 ? 1 / gamma : 1;
  const out = new Float32Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    let v = gray[i];
    v = clamp255(v + brightness);
    v = clamp255(contrastFactor * (v - 128) + 128);
    v = clamp255(255 * Math.pow(v / 255, invGamma));
    if (invert) v = 255 - v;
    out[i] = v;
  }
  return out;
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
// floor(targetWidth/cols) — an earlier approach — loses the remainder (e.g.
// cols=137 -> cellWidth=2 -> width=274, not 384), and that short width then
// flows into `packRowsMsb`/`buildJob` downstream, whose byte-length check
// (`packedBytes.length !== bytesPerRow * heightDots`, tspl.js) assumes the
// FIXED 48-byte/row printhead width — a live 3D/word-art scene or gallery
// sticker whose column count doesn't divide 384 evenly would throw at print
// time. A fractional cell width keeps the canvas exactly `targetWidth` wide
// (canvas fillText/font-size accept fractional px fine) while still scaling
// height proportionally.
//
// `cellAspect` (height/width of one source character cell, default 1 =
// square) matters for any art captured from a glyphcss `<pre>`: glyphcss's
// own rasterizer projects assuming `cellAspect` (2 by default —
// GLYPHCSS_CELL_ASPECT above) TALL cells and relies on the browser's real
// monospace line-height to restretch the grid back to correct proportions
// on screen. Re-rasterizing that same TEXT with square cells (cellAspect=1,
// this function's default, correct for hand-authored square-cell ASCII)
// silently halves every glyphcss-sourced image's height relative to its
// width — a wide object reads as fine, but anything already elongated (a
// word-art word, a tall letterform) comes out as an unreadable thin strip.
// Callers passing glyphcss output MUST pass GLYPHCSS_CELL_ASPECT explicitly.
export function asciiArtDimensions(art, targetWidth = PRINT_WIDTH, cellAspect = 1) {
  const lines = art.replace(/\s+$/, "").split("\n");
  const cols = Math.max(1, ...lines.map((line) => line.length));
  const cellWidth = targetWidth / cols;
  const width = targetWidth;
  const height = Math.max(1, Math.round(cellWidth * cellAspect * lines.length));
  return { lines, cols, cellWidth, cellAspect, width, height };
}

// Renders monospace ASCII art onto a canvas as black-on-white glyphs, scaled
// so its widest line exactly fills `targetWidth` — the same shape a loaded
// image leaves behind (canvas ready for getGrayscale), so a gallery preset,
// a live 3D/word-art scene, and a dropped photo all share one dither/print
// pipeline downstream, always at the printer's fixed dot width. See
// asciiArtDimensions's doc for `cellAspect` — pass GLYPHCSS_CELL_ASPECT for
// any art captured from a glyphcss `<pre class="glyph-output">`.
export function renderAsciiArt(art, canvas, targetWidth = PRINT_WIDTH, cellAspect = 1) {
  const { lines, cellWidth, width, height } = asciiArtDimensions(art, targetWidth, cellAspect);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  ctx.font = `${cellWidth}px ui-monospace, "JetBrains Mono", "SF Mono", Menlo, monospace`;
  ctx.textBaseline = "top";
  // Draw in SQUARE-cell coordinates (row*cellWidth, matching the font size),
  // then stretch the whole thing vertically by cellAspect via the canvas
  // transform. Scaling the context rather than the font size keeps each
  // glyph's own ink-density shape intact (a "." still covers much less of
  // its cell than a "@") while correctly restoring row spacing.
  ctx.save();
  ctx.scale(1, cellAspect);
  lines.forEach((line, row) => {
    for (let col = 0; col < line.length; col++) {
      if (line[col] !== " ") ctx.fillText(line[col], col * cellWidth, row * cellWidth);
    }
  });
  ctx.restore();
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
