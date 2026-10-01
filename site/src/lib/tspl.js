// Binary-safe TSPL jobs for Classic Bluetooth SPP.
import { BYTES_PER_ROW } from "./raster.js";
export { BYTES_PER_ROW };

// Source rasters use 1 = black; TSPL uses 0 = burn. Invert exactly once.
export function invertBits(bytes) {
  return Uint8Array.from(bytes, (byte) => ~byte & 0xff);
}

export function buildJobHeader({ heightDots, bytesPerRow = BYTES_PER_ROW, density = 10 }) {
  if (!Number.isInteger(heightDots) || heightDots <= 0) {
    throw new Error("tspl: heightDots must be a positive integer");
  }
  // A dot is exactly 1/8 mm for this printer. Keep the full eighth-mm
  // precision: rounding SIZE makes the printer replay part of its buffer.
  const heightMm = heightDots % 8 === 0 ? `${heightDots / 8}.0` : String(heightDots / 8);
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

// packedBytes must already be inverted into printer polarity.
export function buildJob({
  heightDots,
  packedBytes,
  density = 10,
  bytesPerRow = BYTES_PER_ROW,
}) {
  if (packedBytes.length !== bytesPerRow * heightDots) {
    throw new Error(
      `tspl: packedBytes length ${packedBytes.length} does not match ${bytesPerRow}x${heightDots}`
    );
  }
  const payload = new Uint8Array(packedBytes);
  const header = buildJobHeader({ heightDots, bytesPerRow, density });
  const trailer = buildJobTrailer();
  const bytes = new Uint8Array(header.length + payload.length + trailer.length);
  bytes.set(header, 0);
  bytes.set(payload, header.length);
  bytes.set(trailer, header.length + payload.length);
  return { bytes, header, payload, trailer };
}
