// @ts-check
// JADENS JD-166 (and PeriPage A40 / PD-A4 family): 203 dpi portable A4 thermal
// printer. Uses the PeriPage `10 FF` vendor commands and `1F 00` compressed
// raster blocks (raw DEFLATE with windowBits=10 + big-endian Adler-32).
// Verified against Jadens's official `CPrinterPeriPage` filter (`JD-166.ppd`,
// cupsModelNumber 24) and real JD-166 hardware (FW V2.0.2). See RESEARCH.md.
import { deflateWindow10, packRows } from "../primitives/index.js";

export const ROW_BYTES = 208; // 0xD0: hardware-verified 208 mm print width (1 mm margin each side on 210 mm A4)
export const WIDTH_DOTS = ROW_BYTES * 8; // 1664 dots at 8 dots/mm (203 dpi)
export const DEFAULT_HEIGHT_MM = 297; // A4 sheet height

/** Media tracking byte sent in `10 FF 10 03 <byte>` (matches CPrinterPeriPage::cmdInit). */
export const JD166_MEDIA = {
  fold: 0x00, // black-mark / fan-fold A4 or US Letter paper
  roll: 0x01, // continuous rolled paper / plain cut sheets
  gap: 0x02, // gap label paper
  perforated: 0x03, // perforated paper
};

const START_JOB = Uint8Array.from([0x10, 0xff, 0xfe, 0x01]);
const ESC_INIT = Uint8Array.from([0x1b, 0x40, 0x00]);
const ALIGN_CENTER = Uint8Array.from([0x1b, 0x61, 0x01]);
const FORM_FEED = Uint8Array.from([0x1d, 0x0c]);
const CUT_LINE = Uint8Array.from([0x10, 0x50]);
const END_JOB = Uint8Array.from([0x10, 0xff, 0xfe, 0x45]);
const HANDSHAKE = Uint8Array.from([0x10, 0xff, 0x70]);

/** Pipe-separated `10 FF 70` device info reply: name|mac1|mac2|fw|sn|battery... */
const INFO_PATTERN = /([^|\r\n]+)\|((?:[0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2})\|([^|\r\n]+)\|([^|\r\n]+)\|([^|\r\n]+)\|(\d+)/;

/**
 * Build one compressed `1F 00` print job for the JD-166 / PeriPage A4 family.
 * Raster is MSB-first, 1 = burn (black), 208 bytes (1664 dots) per row.
 * @param {{ packed: Uint8Array, height: number, density?: number, media?: keyof typeof JD166_MEDIA, feedDots?: number }} job
 */
export function buildJd166Job({ packed, height, density = 2, media = "roll", feedDots = 0 }) {
  if (!Number.isInteger(height) || height <= 0 || height > 0xffff) {
    throw new Error("jd166: height must be an integer between 1 and 65535");
  }
  if (packed.length !== ROW_BYTES * height) {
    throw new Error(`jd166: raster is ${packed.length} bytes, expected ${ROW_BYTES}x${height}`);
  }
  const mediaByte = JD166_MEDIA[media];
  if (mediaByte === undefined) {
    throw new Error(`jd166: unknown media "${media}"; use ${Object.keys(JD166_MEDIA).join(", ")}`);
  }
  const clampedDensity = Math.max(0, Math.min(15, Math.round(density)));
  const payload = deflateWindow10(packed);

  const rasterHeader = Uint8Array.from([
    0x1f, 0x00,
    (ROW_BYTES >> 8) & 0xff, ROW_BYTES & 0xff,
    (height >> 8) & 0xff, height & 0xff,
    (payload.length >>> 24) & 0xff,
    (payload.length >>> 16) & 0xff,
    (payload.length >>> 8) & 0xff,
    payload.length & 0xff,
  ]);

  const parts = [
    START_JOB,
    Uint8Array.from([0x10, 0xff, 0x10, 0x03, mediaByte]),
    ESC_INIT,
    Uint8Array.from([0x10, 0xff, 0x10, 0x00, clampedDensity]),
    ALIGN_CENTER,
    rasterHeader,
    payload,
  ];

  // Optional trailing feed in ESC J chunks of up to 255 dot rows.
  let remaining = Math.max(0, Math.round(feedDots));
  while (remaining > 0) {
    const step = Math.min(255, remaining);
    parts.push(Uint8Array.from([0x1b, 0x4a, step]));
    remaining -= step;
  }

  parts.push(media === "roll" ? CUT_LINE : FORM_FEED);
  parts.push(END_JOB);

  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const STATUS_ERRORS = {
  0x01: "out of paper",
  0x02: "cover open",
  0x03: "print head overheated",
  0x04: "low battery",
};

/**
 * JD-166 / PeriPage reply parser.
 * - Handshake: `10 FF 70` pipe-delimited device info string.
 * - After arm(): consumes 2-byte `FB`/`FC`/`FD`/`FE`/`FF` status/error/flow
 *   frames and `4F 4B` (`OK`), and completes on `0xAA` (sent after `10 FF FE 45`).
 */
export class Jd166Replies {
  constructor() {
    this.pending = [];
    this.textBuffer = "";
    this.handshake = false;
    this.armed = false;
    this.done = false;
    /** @type {{ name: string, classicMac: string, bleMac: string, firmware: string, serial: string, battery: number } | null} */
    this.info = null;
    /** @type {string | null} */
    this.error = null;
  }

  arm() {
    this.pending = [];
    this.textBuffer = "";
    this.armed = true;
    this.done = false;
    this.error = null;
  }

  feed(bytes) {
    if (!this.armed) {
      for (const byte of bytes) {
        if (byte >= 0x20 && byte <= 0x7e) this.textBuffer += String.fromCharCode(byte);
        if (this.textBuffer.length > 512) this.textBuffer = this.textBuffer.slice(-512);
      }
      const match = INFO_PATTERN.exec(this.textBuffer);
      if (match) {
        this.info = {
          name: match[1],
          classicMac: match[2],
          bleMac: match[3],
          firmware: match[4],
          serial: match[5],
          battery: Number(match[6]),
        };
        this.handshake = true;
      }
      return;
    }

    for (const byte of bytes) {
      this.pending.push(byte);
      this.#parse();
    }
  }

  #parse() {
    const p = this.pending;
    while (p.length) {
      const b = p[0];
      if (b === 0xaa) {
        p.shift();
        this.done = true;
      } else if (b === 0x4f) {
        // ASCII "OK" (4F 4B) ack from density or end-of-job prefix.
        if (p.length < 2) return;
        if (p[1] === 0x4b) p.splice(0, 2);
        else p.shift();
      } else if (b >= 0xfb && b <= 0xff) {
        // 2-byte printer status/flow/error frames: FB xx, FC xx, FD xx, FE xx, FF xx.
        if (p.length < 2) return;
        const code = p[1];
        if (b === 0xff && STATUS_ERRORS[code]) this.error = STATUS_ERRORS[code];
        p.splice(0, 2);
      } else {
        p.shift();
      }
    }
  }
}

export const jd166 = {
  id: "jd166",
  name: "JD-166",
  aliases: ["JADENS", "PD-A4", "PeriPage A40"],
  bluetoothName: "JD-166",
  media: {
    kind: "sheet",
    widthDots: WIDTH_DOTS,
    widthMm: 208,
    heightMm: DEFAULT_HEIGHT_MM,
    paperMm: 210,
    dotsPerMm: 8,
  },
  /** BLE (FF00/FF02/FF01/FF03) works with zero OS pairing on macOS; Classic SPP channel 1 also works once paired. */
  connect: { requirePaired: false, openBasebandFirst: false, preferBleOnMac: true },
  handshakeName: "device-info reply",
  /** Hardware check (2026-12-07): printer sends `fb 02` idle ~3.1 s after `aa`. */
  settleMs: 3500,
  handshake: HANDSHAKE,
  /** JD-166.ppd defines Darkness 0..4 (default 2). */
  density: ({ dark = false, light = false } = {}) => (dark ? 4 : light ? 1 : 2),
  /** Raster size for artwork of this aspect: full 208 mm width, height follows (clamped 10..500 mm). */
  fit(sourceWidth, sourceHeight, { widthDots = WIDTH_DOTS } = {}) {
    const height = Math.round((sourceHeight * widthDots) / sourceWidth);
    return { width: widthDots, height: Math.max(80, Math.min(4000, height)) };
  },
  feedMm: 0,
  /**
   * bits are the page as it reads, 1 = black, up to 1664 dots (208 mm) wide.
   * Artwork narrower than 1664 dots is centred across the 208 mm printhead.
   */
  buildJob({ bits, width, height, density = 2, feedMm = 0, media = "roll" }) {
    if (width > WIDTH_DOTS) throw new Error(`jd166: artwork is ${width} dots wide; the head holds ${WIDTH_DOTS}`);
    const page = new Uint8Array(WIDTH_DOTS * height);
    const offsetX = Math.floor((WIDTH_DOTS - width) / 2);
    for (let y = 0; y < height; y++) {
      page.set(bits.subarray(y * width, y * width + width), y * WIDTH_DOTS + offsetX);
    }
    return buildJd166Job({
      packed: packRows(page, WIDTH_DOTS, height),
      height,
      density,
      media,
      feedDots: Math.round(feedMm * 8),
    });
  },
  createReplies: () => new Jd166Replies(),
};
