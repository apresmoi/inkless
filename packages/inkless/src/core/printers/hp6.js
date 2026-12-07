// @ts-check
// HP6-C 12 mm label maker: framed binary packets over Classic SPP.
// Frames are `64 cmd seq len16le payload 00 00 00 00 9b`; replies carry a real
// checksum and a `34 12` magic before the terminator. See RESEARCH.md.
import { packRows } from "../primitives/index.js";

export const ROW_BYTES = 12;
export const WIDTH_DOTS = ROW_BYTES * 8; // 96 dots across the tape
export const LABEL_ROWS = 288; // 36 mm at 8 dots/mm
const REPLY_OVERHEAD = 10;
const MAX_REPLY = 600;

export function frame(command, sequence, payload = new Uint8Array(0)) {
  if (payload.length > 0xffff) throw new Error("hp6: payload exceeds one frame");
  const out = new Uint8Array(payload.length + 10);
  out.set([0x64, command, sequence & 0xff, payload.length & 0xff, payload.length >> 8]);
  out.set(payload, 5);
  out.set([0, 0, 0, 0, 0x9b], 5 + payload.length);
  return out;
}

/**
 * Speed, density, start, raster, end: the vendor app's exact order. The raster
 * goes out as-is; this printer burns 1 bits, so nothing is inverted.
 * @param {Uint8Array} rows printer-order rows, 12 bytes each
 */
export function buildHp6Job(rows, { density = 9, firstSequence = 1 } = {}) {
  if (rows.length % ROW_BYTES !== 0) throw new Error("hp6: raster is not whole rows");
  if (density < 0 || density > 255) throw new Error("hp6: density must fit one byte");
  const frames = [];
  let seq = firstSequence;
  const add = (command, payload) => frames.push(frame(command, seq++, Uint8Array.from(payload)));
  add(0x0a, [25]); // speed, fixed in the app
  add(0x09, [density]);
  add(0x03, [0x02, 0x20, 0x03]); // start of job
  add(0x02, [0x0b, 0x00]); // paper/mode selector, as captured
  // 288-byte chunks = 24 rows, like the app; a short last chunk is fine.
  for (let offset = 0; offset < rows.length; offset += 288) {
    frames.push(frame(0x00, seq++, rows.subarray(offset, Math.min(rows.length, offset + 288))));
  }
  add(0x03, [0x01, 0x20, 0x03]); // end of job
  const out = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of frames) {
    out.set(f, at);
    at += f.length;
  }
  return out;
}

/**
 * Centre landscape artwork (the label as it reads, up to 288 x 96) and turn it
 * a quarter turn into printer rows: row 0 is the label's trailing edge, each
 * row runs across the tape.
 * @param {Uint8Array} landscape packed rows, 1 = black
 */
export function rasterRows(landscape, bytesPerRow, height, rows = LABEL_ROWS) {
  if (bytesPerRow <= 0 || height <= 0) throw new Error("hp6: empty raster");
  if (bytesPerRow * 8 > rows) throw new Error(`hp6: artwork is ${bytesPerRow * 8} dots long; the label holds ${rows}`);
  if (height > WIDTH_DOTS) throw new Error(`hp6: artwork is ${height} dots tall; the label holds ${WIDTH_DOTS}`);
  const offsetX = Math.floor((rows - bytesPerRow * 8) / 2);
  const offsetY = Math.floor((WIDTH_DOTS - height) / 2);
  const out = new Uint8Array(ROW_BYTES * rows);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < bytesPerRow * 8; x++) {
      if (!(landscape[y * bytesPerRow + (x >> 3)] & (0x80 >> (x & 7)))) continue;
      const row = rows - 1 - (x + offsetX);
      const column = y + offsetY;
      out[row * ROW_BYTES + (column >> 3)] |= 0x80 >> (column & 7);
    }
  }
  return out;
}

/** Width to rasterise artwork at so it fits the label both ways. */
export function fitWidth(aspectRatio, rows = LABEL_ROWS) {
  if (!(aspectRatio > 0)) return rows;
  return Math.max(8, Math.min(rows, Math.round(WIDTH_DOTS * aspectRatio)));
}

/**
 * The serial-number reply (`f2`) is the handshake. After arm(), a status frame
 * (`ff`) reporting printing (payload byte 3, bit 0x08) and a later one
 * reporting idle means the label is done.
 */
export class Hp6Replies {
  constructor() {
    this.pending = [];
    this.handshake = false;
    this.printing = false;
    this.done = false;
  }

  arm() {
    this.pending = [];
    this.printing = false;
    this.done = false;
  }

  feed(bytes) {
    for (const byte of bytes) {
      if (this.pending.length === MAX_REPLY) this.pending.shift();
      this.pending.push(byte);
      this.#parse();
    }
  }

  #parse() {
    const p = this.pending;
    while (p.length) {
      if (p[0] !== 0x64) {
        p.shift();
        continue;
      }
      if (p.length < 5) return;
      const payload = p[3] | (p[4] << 8);
      const total = payload + REPLY_OVERHEAD;
      if (total > MAX_REPLY) {
        p.shift();
        continue;
      }
      if (p.length < total) return;
      if (p[total - 1] !== 0x9b) {
        p.shift();
        continue;
      }
      if (p[1] === 0xf2) this.handshake = true;
      if (p[1] === 0xff && payload >= 3) {
        if (p[7] & 0x08) this.printing = true;
        else if (this.printing) this.done = true;
      }
      p.splice(0, total);
    }
  }
}

export const hp6 = {
  id: "hp6",
  name: "HP6-C",
  aliases: [],
  bluetoothName: "HP6",
  media: { kind: "label", widthDots: LABEL_ROWS, heightDots: WIDTH_DOTS, widthMm: 36, heightMm: 12, dotsPerMm: 8 },
  /** It forgets its link key when the phone app pairs; macOS re-pairs on connect, and RFCOMM needs baseband first. */
  connect: { requirePaired: false, openBasebandFirst: true },
  handshakeName: "serial-number reply",
  /** Pause between labels; not measured on this printer yet, kept like the PM290's. */
  settleMs: 1500,
  handshake: frame(0x12, 1),
  density: ({ dark = false, light = false } = {}) => (dark ? 13 : light ? 5 : 9),
  /** Fit inside the 288 x 96 landscape label, keeping the aspect ratio. */
  fit(sourceWidth, sourceHeight) {
    const aspect = sourceWidth / sourceHeight;
    const width = fitWidth(aspect);
    return { width, height: Math.max(8, Math.min(WIDTH_DOTS, Math.round(width / aspect))) };
  },
  /** bits are the label as it reads, 1 = black, at most 288 x 96. */
  buildJob({ bits, width, height, density = 9 }) {
    const bytesPerRow = Math.ceil(width / 8);
    return buildHp6Job(rasterRows(packRows(bits, width, height), bytesPerRow, height), { density, firstSequence: 1 });
  },
  createReplies: () => new Hp6Replies(),
};
