// @ts-check
// Artwork sniffing and previews.
import { createCanvas } from "@napi-rs/canvas";

export async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export function isImage(bytes) {
  const sig = (...b) => b.every((v, i) => bytes[i] === v);
  return sig(0x89, 0x50, 0x4e, 0x47) || sig(0xff, 0xd8, 0xff) || sig(0x47, 0x49, 0x46) ||
    (sig(0x52, 0x49, 0x46, 0x46) && bytes.subarray(8, 12).toString() === "WEBP") ||
    bytes.subarray(0, 512).toString().includes("<svg");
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
