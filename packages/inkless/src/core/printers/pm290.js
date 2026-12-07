// @ts-check
// PM290 / Labelnize / TYPONOS: TSPL text with a binary BITMAP over Classic SPP.
// Framing matches the captured vendor-app jobs byte for byte (see RESEARCH.md).
import { packRows } from "../primitives/index.js";

const WIDTH_DOTS = 384;
const BYTES_PER_ROW = WIDTH_DOTS / 8;
const encode = (text) => new TextEncoder().encode(text);
const CONFIG_PREFIX = encode("CONFIG ");
const CONFIG_LENGTH = 19;
/**
 * The tear edge sits about 10.5 mm past the head (the blank lead before a
 * print, measured 2026-12-06): blank paper after each label carries its end out.
 */
const FEED_MM = 12;

/** SIZE needs the exact eighth-millimetre height or the printer replays its buffer. */
function heightMm(dots) {
  const eighths = [".0", ".125", ".25", ".375", ".5", ".625", ".75", ".875"];
  return `${Math.floor(dots / 8)}${eighths[dots % 8]}`;
}

/** @param {{ packed: Uint8Array, height: number, density?: number }} job packed rows, 1 = black */
export function buildTsplJob({ packed, height, density = 10 }) {
  if (!Number.isInteger(height) || height <= 0) throw new Error("pm290: height must be a positive integer");
  if (packed.length !== BYTES_PER_ROW * height) {
    throw new Error(`pm290: raster is ${packed.length} bytes, expected ${BYTES_PER_ROW}x${height}`);
  }
  const header = encode(
    `SIZE 54.0 mm,${heightMm(height)} mm\r\nDIRECTION 0,0\r\nDENSITY ${density}\r\nCLS\r\nPRINT 1\r\n` +
      `BITMAP 0,0,${BYTES_PER_ROW},${height},1,`,
  );
  const trailer = encode("ALLEND\r\n\r\n");
  const out = new Uint8Array(header.length + packed.length + trailer.length);
  out.set(header);
  // TSPL burns 0 bits: invert exactly once, here.
  for (let i = 0; i < packed.length; i++) out[header.length + i] = ~packed[i] & 0xff;
  out.set(trailer, header.length + packed.length);
  return out;
}

/**
 * Printer replies: a 19-byte `CONFIG ...\r\n` answer to `CONFIG?`, `f0` acks,
 * `63 20` progress and `63 00` completion. Split-safe: bytes may arrive in any
 * chunking, and a `63 00` inside another frame never counts.
 */
export class Pm290Replies {
  constructor() {
    this.pending = [];
    this.handshake = false;
    this.armed = false;
    this.done = false;
  }

  /** Forget anything before the job starts so a stale completion can't finish it. */
  arm() {
    this.pending = [];
    this.armed = true;
    this.done = false;
  }

  feed(bytes) {
    for (const byte of bytes) {
      this.pending.push(byte);
      this.#parse();
    }
  }

  #parse() {
    const p = this.pending;
    while (p.length) {
      if (p[0] === 0xf0) {
        if (p.length < 4) return;
        p.splice(0, 4);
      } else if (p[0] === 0x63) {
        if (p.length < 2) return;
        if (p[1] === 0x00) {
          p.splice(0, 2);
          if (this.armed) this.done = true;
        } else if (p[1] === 0x20) {
          if (p.length < 5) return;
          p.splice(0, 5);
        } else p.shift();
      } else if (p[0] === CONFIG_PREFIX[0]) {
        const n = Math.min(p.length, CONFIG_PREFIX.length);
        if (p.slice(0, n).some((b, i) => b !== CONFIG_PREFIX[i])) p.shift();
        else if (p.length < CONFIG_LENGTH) return;
        else if (p[17] === 0x0d && p[18] === 0x0a) {
          p.splice(0, CONFIG_LENGTH);
          this.handshake = true;
        } else p.shift();
      } else p.shift();
    }
  }
}

export const pm290 = {
  id: "pm290",
  name: "PM290",
  aliases: ["Labelnize", "TYPONOS"],
  bluetoothName: "PM290",
  media: { kind: "roll", widthDots: WIDTH_DOTS, widthMm: 48, paperMm: 54, dotsPerMm: 8 },
  /** The PM290 keeps its link key; it must be paired before connecting. */
  connect: { requirePaired: true, openBasebandFirst: false },
  handshakeName: "CONFIG reply",
  /** After reporting a label done, it ignores a new job for about a second (measured: 0.5 s fails, 1 s works). */
  settleMs: 1500,
  handshake: encode("CONFIG?\r\n"),
  density: ({ dark = false, light = false } = {}) => (dark ? 15 : light ? 6 : 10),
  /** Raster size for artwork of this aspect: full width, height follows. */
  fit(sourceWidth, sourceHeight, { widthDots = WIDTH_DOTS } = {}) {
    return { width: widthDots, height: Math.max(8, Math.round((sourceHeight * widthDots) / sourceWidth)) };
  },
  feedMm: FEED_MM,
  /** bits are the artwork as it reads, 1 = black, up to 384 dots wide; feedMm of blank paper follows it. */
  buildJob({ bits, width, height, density = 10, feedMm = FEED_MM }) {
    if (width > WIDTH_DOTS) throw new Error(`pm290: artwork is ${width} dots wide; the head holds ${WIDTH_DOTS}`);
    const rows = height + Math.round(feedMm * 8);
    const page = new Uint8Array(WIDTH_DOTS * rows);
    for (let y = 0; y < height; y++) page.set(bits.subarray(y * width, y * width + width), y * WIDTH_DOTS);
    return buildTsplJob({ packed: packRows(page, WIDTH_DOTS, rows), height: rows, density });
  },
  createReplies: () => new Pm290Replies(),
};
