// TSPL job building + the BLE byte sanitiser. Pure byte-level protocol code —
// no Web Bluetooth here, see printer.js for the transport.

import { BYTES_PER_ROW } from "./raster.js";

export { BYTES_PER_ROW };

// FF02 is a C-string pipe: any of these bytes truncates the job.
export const FORBIDDEN_BYTES = new Set([0x00, 0x0a, 0x0d, 0x1a]);

// TSPL head: 0 = burn, 1 = skip. Rasters are authored 1 = black, so this
// runs exactly once, before the BLE sanitiser (which then works in the
// printer's own bit polarity).
export function invertBits(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = ~bytes[i] & 0xff;
  return out;
}

// Rewrites any forbidden byte by setting one bit, starting from
// (row + column) % 8 and walking forward until the result clears the
// forbidden set. Diagonal start scatters the lost dots instead of lining
// them into a vertical stripe every 8px. An already-safe byte is never
// touched — this is a targeted repair, not a blanket transform.
//
// The walk has to re-check membership after every candidate, not just take
// the first bit tried: OR-ing 0x10 into 0x0A produces 0x1A, which is itself
// forbidden. Setting all 8 bits always lands on 0xFF (safe), so the loop is
// guaranteed to terminate within 8 steps.
export function sanitizeForBle(bytes, bytesPerRow = BYTES_PER_ROW) {
  const out = new Uint8Array(bytes);
  for (let i = 0; i < out.length; i++) {
    const original = out[i];
    if (!FORBIDDEN_BYTES.has(original)) continue;
    const row = Math.floor(i / bytesPerRow);
    const col = i % bytesPerRow;
    const start = (row + col) % 8;
    let fixed = original;
    for (let k = 0; k < 8; k++) {
      const bit = (start + k) % 8;
      const mask = 0x80 >> bit;
      const candidate = original | mask;
      if (!FORBIDDEN_BYTES.has(candidate)) {
        fixed = candidate;
        break;
      }
    }
    out[i] = fixed;
  }
  return out;
}

export function buildJobHeader({ heightDots, bytesPerRow = BYTES_PER_ROW, density = 10 }) {
  if (!Number.isInteger(heightDots) || heightDots <= 0) {
    throw new Error("tspl: heightDots must be a positive integer");
  }
  const heightMm = (heightDots / 8).toFixed(1);
  const text =
    `SIZE 54.0 mm,${heightMm} mm\r\n` +
    `DIRECTION 0,0\r\n` +
    `DENSITY ${density}\r\n` +
    `CLS\r\n` +
    `PRINT 1\r\n` +
    `BITMAP 0,0,${bytesPerRow},${heightDots},1,`;
  return new TextEncoder().encode(text);
}

export function buildJobTrailer() {
  return new TextEncoder().encode("ALLEND\r\n\r\n");
}

// packedBytes must already be inverted (printer polarity). `sanitize`
// defaults on because Web Bluetooth only ever drives the BLE transport.
export function buildJob({
  heightDots,
  packedBytes,
  density = 10,
  bytesPerRow = BYTES_PER_ROW,
  sanitize = true,
}) {
  if (packedBytes.length !== bytesPerRow * heightDots) {
    throw new Error(
      `tspl: packedBytes length ${packedBytes.length} does not match ${bytesPerRow}x${heightDots}`
    );
  }
  const payload = sanitize ? sanitizeForBle(packedBytes, bytesPerRow) : new Uint8Array(packedBytes);
  const header = buildJobHeader({ heightDots, bytesPerRow, density });
  const trailer = buildJobTrailer();
  const bytes = new Uint8Array(header.length + payload.length + trailer.length);
  bytes.set(header, 0);
  bytes.set(payload, header.length);
  bytes.set(trailer, header.length + payload.length);
  return { bytes, header, payload, trailer };
}
