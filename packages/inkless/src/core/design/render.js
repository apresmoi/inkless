// @ts-check
// Design document -> 1-bit pages. Browser and Node share this: the caller
// injects canvas creation and image loading (DOM canvas or @napi-rs/canvas).
import { countInk, rgbaToGray } from "../primitives/index.js";
import { applyFilter } from "./filters.js";
import { code128Bars, qrModules } from "./codes.js";
import { DOTS_PER_MM, PRINTER_SIZES, PT_TO_MM, normalizeDesign, pageDots } from "./schema.js";

/**
 * `Path2D` is only needed for path elements; pass it when the canvas library
 * does not expose it globally (@napi-rs/canvas does not).
 * @typedef {{ createCanvas(width: number, height: number): any, loadImage(src: string): Promise<any>, Path2D?: any }} CanvasKit
 * @typedef {{ bits: Uint8Array, width: number, height: number, ink: number }} RenderedPage  bits: 1 = black
 */

// Local element bitmaps hold INK (black), WHITE (opaque white, e.g. inverted
// text or an image's light dots) or NONE (the page shows through).
const NONE = 0;
const INK = 1;
const WHITE = 2;

const FONTS = {
  sans: '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", "DejaVu Sans", sans-serif',
  serif: 'Georgia, "Times New Roman", "Liberation Serif", "DejaVu Serif", serif',
  mono: 'Menlo, "SF Mono", Consolas, "Liberation Mono", "DejaVu Sans Mono", "Courier New", monospace',
  display: 'Impact, "Arial Black", "Helvetica Neue", Arial, "DejaVu Sans", sans-serif',
};
const LINE_MM = 0.3;

/**
 * A local bitmap: the element box plus `pad` dots on every side (strokes may
 * overhang the box), row-major.
 * @typedef {{ data: Uint8Array, lw: number, lh: number, pad: number }} Local
 */
const blank = (w, h, pad) => {
  const lw = Math.max(1, w + 2 * pad);
  const lh = Math.max(1, h + 2 * pad);
  return { data: new Uint8Array(lw * lh), lw, lh, pad };
};

/** Context of a fresh transparent canvas. */
function drawing(kit, w, h) {
  const ctx = kit.createCanvas(Math.max(1, w), Math.max(1, h)).getContext("2d");
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  return ctx;
}

/** Crisp ink from whatever was drawn: alpha at or above one half. */
function inkFromCanvas(ctx, local) {
  const { data } = ctx.getImageData(0, 0, local.lw, local.lh);
  for (let i = 0; i < local.data.length; i++) if (data[i * 4 + 3] >= 128) local.data[i] = INK;
  return local;
}

function drawText(el, kit, w, h) {
  const local = blank(w, h, 0);
  const lines = String(el.text ?? "").split("\n");
  const lineHeight = el.lineHeight ?? 1.2;
  const font = FONTS[el.font] ?? FONTS.sans;
  const ctx = drawing(kit, w, h);
  const setFont = (px) => { ctx.font = `${el.weight ?? 400} ${px}px ${font}`; };
  const fits = (px) => {
    setFont(px);
    return lines.length * lineHeight * px <= h && Math.max(...lines.map((l) => ctx.measureText(l).width)) <= w;
  };
  let px;
  if (el.sizePt) px = el.sizePt * PT_TO_MM * DOTS_PER_MM;
  else {
    let lo = 1;
    let hi = Math.max(2, h);
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid; else hi = mid;
    }
    px = lo;
  }
  setFont(px);
  const align = el.align ?? "left";
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  const x = align === "center" ? w / 2 : align === "right" ? w : 0;
  lines.forEach((line, i) => ctx.fillText(line, x, (i + 0.5) * lineHeight * px));
  return inkFromCanvas(ctx, local);
}

function roundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawShape(el, kit, w, h) {
  const stroke = (el.strokeMm ?? LINE_MM) * DOTS_PER_MM;
  const line = el.shape === "line";
  const local = blank(w, h, line ? Math.ceil(stroke / 2) + 1 : 0);
  const ctx = drawing(kit, local.lw, local.lh);
  ctx.lineWidth = stroke;
  const { pad } = local;
  if (line) {
    ctx.beginPath();
    ctx.moveTo(pad, pad);
    ctx.lineTo(pad + w, pad + h);
    ctx.stroke();
  } else {
    // Strokes sit inside the box, so a rect or ellipse never grows past it.
    const inset = el.fill ? 0 : stroke / 2;
    if (el.shape === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(w / 2, h / 2, Math.max(0, w / 2 - inset), Math.max(0, h / 2 - inset), 0, 0, 2 * Math.PI);
    } else {
      roundedRect(ctx, inset, inset, w - 2 * inset, h - 2 * inset, (el.radiusMm ?? 0) * DOTS_PER_MM);
    }
    if (el.fill) ctx.fill(); else ctx.stroke();
  }
  return inkFromCanvas(ctx, local);
}

function drawPath(el, kit, w, h) {
  const PathClass = kit.Path2D ?? globalThis.Path2D;
  if (!PathClass) throw new Error("path elements need kit.Path2D (pass Path2D from your canvas library)");
  const stroke = el.strokeMm ?? LINE_MM;
  const local = blank(w, h, el.fill ? 0 : Math.ceil((stroke * DOTS_PER_MM) / 2) + 1);
  const ctx = drawing(kit, local.lw, local.lh);
  ctx.translate(local.pad, local.pad);
  ctx.scale(DOTS_PER_MM, DOTS_PER_MM);
  // Freehand drawings stretch with their box; the pen keeps its width.
  const sx = el.viewW ? w / DOTS_PER_MM / el.viewW : 1;
  const sy = el.viewH ? h / DOTS_PER_MM / el.viewH : 1;
  ctx.scale(sx, sy);
  ctx.lineWidth = stroke / Math.sqrt(sx * sy);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const path = new PathClass(el.d);
  if (el.fill) ctx.fill(path); else ctx.stroke(path);
  return inkFromCanvas(ctx, local);
}

/** Whole-dot modules, centred in the box. */
function drawQr(el, w, h) {
  const grid = qrModules(String(el.value ?? ""));
  const module = Math.max(1, Math.floor(Math.min(w, h) / grid.length));
  const local = blank(w, h, 0);
  const ox = Math.floor((w - module * grid.length) / 2);
  const oy = Math.floor((h - module * grid.length) / 2);
  grid.forEach((row, r) => row.forEach((dark, c) => {
    if (!dark) return;
    for (let y = 0; y < module; y++) {
      for (let x = 0; x < module; x++) {
        const px = ox + c * module + x;
        const py = oy + r * module + y;
        if (px >= 0 && px < w && py >= 0 && py < h) local.data[py * w + px] = INK;
      }
    }
  }));
  return local;
}

function drawBarcode(el, w, h) {
  const bars = code128Bars(String(el.value ?? ""));
  const total = bars.reduce((a, b) => a + b, 0);
  const module = Math.max(1, Math.floor(w / total));
  const local = blank(w, h, 0);
  let x = Math.floor((w - module * total) / 2);
  bars.forEach((width, i) => {
    for (let dx = 0; dx < width * module; dx++) {
      if (i % 2 === 0 && x + dx >= 0 && x + dx < w) for (let y = 0; y < h; y++) local.data[y * w + x + dx] = INK;
    }
    x += width * module;
  });
  return local;
}

async function drawImage(el, kit, w, h, load) {
  const img = await load(el.src);
  const fit = el.fit ?? "contain";
  const scale = fit === "stretch" ? null : (fit === "cover" ? Math.max : Math.min)(w / img.width, h / img.height);
  const dw = Math.max(1, Math.round(scale ? img.width * scale : w));
  const dh = Math.max(1, Math.round(scale ? img.height * scale : h));
  // Contain draws only the fitted rectangle, so the empty margin stays untouched.
  const cw = fit === "contain" ? Math.min(dw, w) : w;
  const ch = fit === "contain" ? Math.min(dh, h) : h;
  const ctx = kit.createCanvas(Math.max(1, cw), Math.max(1, ch)).getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, Math.round((cw - dw) / 2), Math.round((ch - dh) / 2), dw, dh);
  const { data } = ctx.getImageData(0, 0, cw, ch);
  const bits = applyFilter(rgbaToGray(data, cw, ch), cw, ch, el.filter ?? { mode: "dither", style: "floyd" });
  const local = blank(w, h, 0);
  const ox = Math.floor((w - cw) / 2);
  const oy = Math.floor((h - ch) / 2);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) local.data[(oy + y) * w + ox + x] = bits[y * cw + x] ? INK : WHITE;
  return local;
}

/** White on black inside the box: ink turns white, everything else black. */
function invertBox(local, w, h) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y + local.pad) * local.lw + x + local.pad;
      local.data[i] = local.data[i] === INK ? WHITE : INK;
    }
  }
}

/** Stamp a local bitmap on the page, turned `degrees` clockwise around its box centre. */
function composite(page, pageW, pageH, local, x0, y0, w, h, degrees) {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cx = x0 + w / 2;
  const cy = y0 + h / 2;
  const hw = local.lw / 2;
  const hh = local.lh / 2;
  const reachX = Math.abs(hw * cos) + Math.abs(hh * sin);
  const reachY = Math.abs(hw * sin) + Math.abs(hh * cos);
  const yEnd = Math.min(pageH, Math.ceil(cy + reachY));
  const xEnd = Math.min(pageW, Math.ceil(cx + reachX));
  for (let py = Math.max(0, Math.floor(cy - reachY)); py < yEnd; py++) {
    for (let px = Math.max(0, Math.floor(cx - reachX)); px < xEnd; px++) {
      const dx = px + 0.5 - cx;
      const dy = py + 0.5 - cy;
      const lx = Math.floor(dx * cos + dy * sin + hw);
      const ly = Math.floor(-dx * sin + dy * cos + hh);
      if (lx < 0 || ly < 0 || lx >= local.lw || ly >= local.lh) continue;
      const v = local.data[ly * local.lw + lx];
      if (v !== NONE) page[py * pageW + px] = v === INK ? 1 : 0;
    }
  }
}

async function renderElement(el, kit, load) {
  const w = Math.max(0, Math.round(el.w * DOTS_PER_MM));
  const h = Math.max(0, Math.round(el.h * DOTS_PER_MM));
  let local;
  switch (el.type) {
    case "text": local = drawText(el, kit, w, h); break;
    case "image": local = await drawImage(el, kit, w, h, load); break;
    case "shape": local = drawShape(el, kit, w, h); break;
    case "path": local = drawPath(el, kit, w, h); break;
    case "qr": local = drawQr(el, w, h); break;
    case "barcode": local = drawBarcode(el, w, h); break;
    default: throw new Error(`design: unknown element type "${el.type}"`);
  }
  if (el.invert) invertBox(local, w, h);
  return { local, w, h };
}

async function renderOne(design, page, kit, load) {
  const { width, height } = pageDots(design, page);
  const bits = new Uint8Array(width * height);
  for (const el of page.elements) {
    const { local, w, h } = await renderElement(el, kit, load);
    composite(bits, width, height, local, Math.round(el.x * DOTS_PER_MM), Math.round(el.y * DOTS_PER_MM), w, h, el.rotation ?? 0);
  }
  return { bits, width, height, ink: countInk(bits) };
}

/** Each image source loads once per render, however many elements use it. */
function imageLoader(kit) {
  const cache = new Map();
  return (src) => {
    if (!cache.has(src)) cache.set(src, kit.loadImage(src));
    return cache.get(src);
  };
}

/**
 * Render every page at 8 dots/mm, exactly what the printer burns.
 * @param {import("./schema.js").Design} design
 * @param {CanvasKit} kit
 * @returns {Promise<RenderedPage[]>}
 */
export async function renderDesign(design, kit) {
  const doc = normalizeDesign(design);
  const load = imageLoader(kit);
  const pages = [];
  for (const page of doc.pages) pages.push(await renderOne(doc, page, kit, load));
  return pages;
}

/**
 * Render one page: the 1-bit result, as the printer burns it (grayscale
 * artwork before dithering is NOT shown).
 * @returns {Promise<RenderedPage>}
 */
export async function renderPage(design, pageIndex, kit) {
  const doc = normalizeDesign(design);
  const page = doc.pages[pageIndex];
  if (!page) throw new Error(`design: no page ${pageIndex + 1}`);
  return renderOne(doc, page, kit, imageLoader(kit));
}

/**
 * Wrap plain artwork (an image source or text) as a one-element design that
 * fills the printer's label: how `inkless print photo.jpg` and the image
 * studio share one pipeline.
 * @param {{ kind: "image", src: string } | { kind: "text", text: string }} art
 * @param {{ printer?: "pm290" | "hp6" | "jd166", heightMm?: number, filter?: import("./schema.js").ImageFilter, aspect?: number }} [options]
 *   aspect: source width / height, used to size a PM290 label to the artwork.
 */
export function designFromArtwork(art, options = {}) {
  const printer = options.printer ?? "pm290";
  const spec = PRINTER_SIZES[printer];
  const { widthMm } = spec;
  const wanted = options.heightMm ?? (options.aspect > 0 ? widthMm / options.aspect : spec.defaultHeightMm);
  const heightMm = spec.heightMm ?? Math.min(spec.maxHeightMm, Math.max(spec.minHeightMm, Math.round(wanted * DOTS_PER_MM) / DOTS_PER_MM));
  const box = { id: "art", x: 0, y: 0, w: widthMm, h: heightMm };
  const element = art.kind === "image"
    ? { ...box, type: "image", src: art.src, fit: "contain", ...(options.filter && { filter: options.filter }) }
    : { ...box, type: "text", text: art.text, font: "sans", weight: 700, align: "center" };
  return normalizeDesign({ version: 1, printer, size: { widthMm, heightMm }, pages: [{ id: "page-1", elements: [element] }] });
}
