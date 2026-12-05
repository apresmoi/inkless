// @ts-check
// Images and text to the 1-bit raster a printer will burn.
import { readFile, stat } from "node:fs/promises";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { rgbaToGray, adjustGray, dither, invertBits, countInk } from "../core/bits.js";

const MONO = '"SF Mono", Menlo, "DejaVu Sans Mono", "Liberation Mono", monospace';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function isImage(bytes) {
  const sig = (...b) => b.every((v, i) => bytes[i] === v);
  return sig(0x89, 0x50, 0x4e, 0x47) || sig(0xff, 0xd8, 0xff) || sig(0x47, 0x49, 0x46) ||
    (sig(0x52, 0x49, 0x46, 0x46) && bytes.subarray(8, 12).toString() === "WEBP") ||
    bytes.subarray(0, 512).toString().includes("<svg");
}

/**
 * A file path, "-" for stdin, or literal text ("\n" for new lines).
 * @returns {Promise<{ kind: "image", image: any } | { kind: "text", text: string }>}
 */
export async function loadArtwork(input) {
  let bytes = null;
  if (input === "-") bytes = await readStdin();
  else if (await stat(input).then((s) => s.isFile(), () => false)) bytes = await readFile(input);
  if (!bytes) return { kind: "text", text: input.replace(/\\n/g, "\n") };
  if (isImage(bytes)) return { kind: "image", image: await loadImage(bytes) };
  if (bytes.includes(0)) throw new Error(`${input} is neither an image nor text`);
  return { kind: "text", text: bytes.toString("utf8") };
}

/** Text drawn large in a monospace face so ASCII art keeps its columns. */
function textCanvas(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/^\s*\n|\s+$/g, "").split("\n");
  const size = 64;
  const lineHeight = Math.round(size * 1.25);
  const probe = createCanvas(1, 1).getContext("2d");
  probe.font = `bold ${size}px ${MONO}`;
  const width = Math.ceil(Math.max(1, ...lines.map((l) => probe.measureText(l || " ").width))) + size;
  const height = lines.length * lineHeight + size / 2;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#000";
  ctx.font = probe.font;
  ctx.textBaseline = "top";
  lines.forEach((line, i) => ctx.fillText(line, size / 2, size / 4 + i * lineHeight));
  return canvas;
}

/**
 * Fit artwork to a printer and dither it.
 * @param {{ kind: "image", image: any } | { kind: "text", text: string }} art
 * @param {any} printer
 * @param {{ style?: string, level?: number, invert?: boolean, widthDots?: number, sizeMm?: { width: number, height: number }, adjust?: object }} options
 */
export function rasterize(art, printer, options = {}) {
  const source = art.kind === "image" ? art.image : textCanvas(art.text);
  const style = options.style ?? (art.kind === "text" ? "threshold" : "floyd");
  const level = options.level ?? (art.kind === "text" ? 160 : 128);

  // The label area, then the artwork contained and centred inside it.
  let frame = printer.fit(source.width, source.height, { widthDots: options.widthDots });
  if (options.sizeMm) {
    const dpm = printer.media.dotsPerMm;
    frame = { width: Math.round(options.sizeMm.width * dpm), height: Math.round(options.sizeMm.height * dpm) };
    if (printer.media.kind === "label" || frame.width > printer.media.widthDots) {
      throw new Error(`${printer.name} prints at most ${printer.media.widthMm} mm wide; --size does not fit`);
    }
  }
  const scale = Math.min(frame.width / source.width, frame.height / source.height);
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const canvas = createCanvas(frame.width, frame.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, frame.width, frame.height);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, Math.floor((frame.width - w) / 2), Math.floor((frame.height - h) / 2), w, h);

  const { data } = ctx.getImageData(0, 0, frame.width, frame.height);
  const gray = adjustGray(rgbaToGray(data, frame.width, frame.height), options.adjust ?? {});
  let bits = dither(gray, frame.width, frame.height, /** @type {any} */ (style), level);
  if (options.invert) bits = invertBits(bits);
  return { bits, width: frame.width, height: frame.height, ink: countInk(bits), style };
}

/** A black-on-white PNG of exactly what the printer will burn, one pixel per dot. */
export function previewPng({ bits, width, height }, { scale = 1 } = {}) {
  const canvas = createCanvas(width * scale, height * scale);
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(width * scale, height * scale);
  for (let y = 0; y < height * scale; y++) {
    for (let x = 0; x < width * scale; x++) {
      const v = bits[Math.floor(y / scale) * width + Math.floor(x / scale)] ? 0 : 255;
      const o = (y * width * scale + x) * 4;
      image.data[o] = image.data[o + 1] = image.data[o + 2] = v;
      image.data[o + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas.toBuffer("image/png");
}
