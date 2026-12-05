import { test } from "node:test";
import assert from "node:assert/strict";
import * as napi from "@napi-rs/canvas";
import {
  renderDesign, renderPage, designFromArtwork, applyFilter, qrModules, code128Bars,
  normalizeDesign, EXAMPLE_DESIGN, pageDots,
} from "../src/core/index.js";

const kit = { createCanvas: napi.createCanvas, loadImage: napi.loadImage, Path2D: napi.Path2D };

const design = (elements, extra = {}) => normalizeDesign({
  version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 30 }, pages: [{ id: "p", elements }], ...extra,
});
const render = async (elements, extra) => (await renderDesign(design(elements, extra), kit))[0];
const inkIn = (page, x0, y0, x1, y1) => {
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += page.bits[y * page.width + x];
  return n;
};
const box = (page, x, y, w, h) => ({
  inside: inkIn(page, x * 8, y * 8, (x + w) * 8, (y + h) * 8),
  total: page.ink,
});

/** A PNG data URL of a horizontal black-to-white ramp. */
const rampUrl = (w = 96, h = 64) => {
  const canvas = napi.createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, "#000");
  g.addColorStop(1, "#fff");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  return `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
};
const ramp = (w, h) => Float32Array.from({ length: w * h }, (_, i) => ((i % w) / (w - 1)) * 255);
const leftRight = (bits, w, h) => {
  let l = 0;
  let r = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) (x < w / 2 ? (l += bits[y * w + x]) : (r += bits[y * w + x]));
  return [l, r];
};

test("text puts ink inside its box only, in every font and alignment", async () => {
  for (const font of ["sans", "serif", "mono", "display"]) {
    for (const align of ["left", "center", "right"]) {
      const page = await render([{ type: "text", x: 6, y: 5, w: 30, h: 10, text: "Hello\nWorld", font, align, weight: 700 }]);
      const { inside, total } = box(page, 6, 5, 30, 10);
      assert.ok(inside > 200, `${font}/${align} has ink`);
      assert.equal(inside, total, `${font}/${align} stays in its box`);
    }
  }
});

test("text with sizePt is smaller than fitted text", async () => {
  const fitted = await render([{ type: "text", x: 0, y: 0, w: 40, h: 12, text: "Fit" }]);
  const small = await render([{ type: "text", x: 0, y: 0, w: 40, h: 12, text: "Fit", sizePt: 6 }]);
  assert.ok(fitted.ink > small.ink * 2);
});

test("shapes: rect outline, filled ellipse, line, rounded rect", async () => {
  const outline = await render([{ type: "shape", shape: "rect", x: 4, y: 4, w: 20, h: 10, strokeMm: 0.5 }]);
  assert.equal(outline.bits[(4 * 8 + 1) * outline.width + 4 * 8 + 80], 1, "top edge is inked");
  assert.equal(outline.bits[9 * 8 * outline.width + 14 * 8], 0, "centre is empty");
  assert.equal(box(outline, 4, 4, 20, 10).inside, outline.ink);

  const disc = await render([{ type: "shape", shape: "ellipse", x: 4, y: 4, w: 16, h: 16, fill: true }]);
  assert.ok(Math.abs(disc.ink - Math.PI * 64 * 64) < 250, `disc area ${disc.ink}`);
  assert.equal(disc.bits[4 * 8 * disc.width + 4 * 8], 0, "corner is empty");

  const line = await render([{ type: "shape", shape: "line", x: 3, y: 17, w: 42, h: 0, strokeMm: 0.3 }]);
  assert.ok(line.ink >= 42 * 8 * 2 && line.ink <= 42 * 8 * 3);

  const sharp = await render([{ type: "shape", shape: "rect", fill: true, x: 0, y: 0, w: 10, h: 10 }]);
  const round = await render([{ type: "shape", shape: "rect", fill: true, radiusMm: 3, x: 0, y: 0, w: 10, h: 10 }]);
  assert.equal(sharp.ink, 80 * 80);
  assert.ok(round.ink < sharp.ink && round.bits[0] === 0);
});

test("path elements draw SVG path data in millimetres", async () => {
  const stroked = await render([{ type: "path", x: 10, y: 5, w: 20, h: 10, d: "M0 0 L20 10" }]);
  assert.ok(stroked.ink > 150);
  const filled = await render([{ type: "path", x: 10, y: 5, w: 10, h: 10, d: "M0 0 H10 V10 H0 Z", fill: true }]);
  assert.equal(filled.ink, 80 * 80);
  assert.equal(box(filled, 10, 5, 10, 10).inside, filled.ink);
});

test("qr: finder patterns at three corners and the right size for a short string", async () => {
  const grid = qrModules("hello");
  assert.equal(grid.length, 21);
  const finder = (r0, c0) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const ring = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        assert.equal(grid[r0 + r][c0 + c], ring || core, `finder ${r0},${c0} at ${r},${c}`);
      }
    }
  };
  finder(0, 0);
  finder(0, 14);
  finder(14, 0);

  const page = await render([{ type: "qr", x: 4, y: 4, w: 21, h: 21, value: "hello" }]);
  assert.equal(page.bits[4 * 8 * page.width + 4 * 8], 1, "top-left module of the finder");
  assert.equal(box(page, 4, 4, 21, 21).inside, page.ink);
  assert.ok(page.ink > 100 * 64);
});

test("code 128: known checksum and bar structure", () => {
  const values = [..."inkless"].map((c) => c.charCodeAt(0) - 32);
  const checksum = (104 + values.reduce((s, v, i) => s + v * (i + 1), 0)) % 103;
  const bars = code128Bars("inkless");
  assert.equal(bars.length, 9 * 6 + 7, "start, 7 chars, checksum, stop");
  assert.equal(bars.reduce((a, b) => a + b, 0), 11 * 9 + 13);
  assert.deepEqual(bars.slice(0, 6), [2, 1, 1, 2, 1, 4], "start B");
  assert.deepEqual(bars.slice(-7), [2, 3, 3, 1, 1, 1, 2], "stop");
  assert.equal(checksum, 20);
  // The checksum symbol sits just before the stop pattern: value 20 is 221231.
  assert.deepEqual(bars.slice(-13, -7), [2, 2, 1, 2, 3, 1]);
  // The published "PJJ123C" example has checksum 54 with start A (103); start B (104) gives 55.
  assert.deepEqual(code128Bars("PJJ123C").slice(-13, -7), [3, 1, 1, 3, 2, 1]);
  assert.throws(() => code128Bars("é"));
});

test("barcode element draws full-height bars in its box", async () => {
  const page = await render([{ type: "barcode", x: 4, y: 4, w: 40, h: 8, value: "inkless" }]);
  assert.equal(box(page, 4, 4, 40, 8).inside, page.ink);
  const x0 = 4 * 8 + Math.floor((40 * 8 - 112 * 2) / 2);
  assert.equal(page.bits[4 * 8 * page.width + x0], 1, "starts with a bar");
  assert.equal(page.bits[(12 * 8 - 1) * page.width + x0], 1, "bars are full height");
});

test("images: fit modes, and the filter only touches the image area", async () => {
  const src = rampUrl(96, 64);
  const filter = { mode: "threshold" };
  const contain = await render([{ type: "image", x: 4, y: 2, w: 40, h: 20, src, fit: "contain", filter }]);
  const stretch = await render([{ type: "image", x: 4, y: 2, w: 40, h: 20, src, fit: "stretch", filter }]);
  assert.ok(stretch.ink > contain.ink, "contain leaves side margins");
  assert.equal(box(stretch, 4, 2, 40, 20).inside, stretch.ink);
  assert.equal(box(contain, 4, 2, 40, 20).inside, contain.ink);
  const cover = await render([{ type: "image", x: 4, y: 2, w: 40, h: 20, src, fit: "cover", filter }]);
  assert.equal(box(cover, 4, 2, 40, 20).inside, cover.ink);
  // Left half of a ramp is dark.
  const [l, r] = leftRight(stretch.bits.slice(0, stretch.width * 30 * 8), stretch.width, 30 * 8);
  assert.ok(l > r * 2);
});

test("rotation turns an element around its centre; invert makes white on black", async () => {
  const flat = await render([{ type: "shape", shape: "rect", fill: true, x: 10, y: 10, w: 20, h: 4 }]);
  const turned = await render([{ type: "shape", shape: "rect", fill: true, x: 10, y: 10, w: 20, h: 4, rotation: 90 }]);
  assert.equal(turned.ink, flat.ink);
  assert.equal(inkIn(turned, 18 * 8, 2 * 8, 22 * 8, 22 * 8), turned.ink, "now 4 wide, 20 tall around (20, 12)");

  const plain = await render([{ type: "text", x: 4, y: 4, w: 30, h: 10, text: "Hi", weight: 700 }]);
  const inverted = await render([{ type: "text", x: 4, y: 4, w: 30, h: 10, text: "Hi", weight: 700, invert: true }]);
  assert.equal(inverted.ink, 30 * 8 * 10 * 8 - plain.ink);
  assert.equal(inverted.bits[4 * 8 * inverted.width + 4 * 8], 1);
});

test("later elements draw over earlier ones, white image dots included", async () => {
  const page = await render([
    { type: "shape", shape: "rect", fill: true, x: 0, y: 0, w: 10, h: 10 },
    { type: "image", x: 2, y: 2, w: 4, h: 4, fit: "stretch", filter: { mode: "threshold" }, src: rampUrl(8, 8) },
  ]);
  assert.ok(page.ink < 80 * 80, "light image dots punch white into the black rect");
});

test("page size: PM290 from size and per-page heightMm, HP6-C always 288 x 96", async () => {
  const pm = await renderDesign(normalizeDesign({
    version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 20 },
    pages: [{ id: "a", elements: [] }, { id: "b", heightMm: 12.5, elements: [] }],
  }), kit);
  assert.deepEqual(pm.map((p) => [p.width, p.height]), [[384, 160], [384, 100]]);
  const hp = await renderDesign(normalizeDesign({ version: 1, printer: "hp6", size: { widthMm: 99, heightMm: 99 }, pages: [{ id: "a", elements: [] }] }), kit);
  assert.deepEqual([hp[0].width, hp[0].height], [288, 96]);
  assert.equal(hp[0].bits.length, 288 * 96);
});

test("renderPage matches renderDesign and rejects bad indexes", async () => {
  const all = await renderDesign(EXAMPLE_DESIGN, kit);
  const one = await renderPage(EXAMPLE_DESIGN, 0, kit);
  assert.deepEqual(one.bits, all[0].bits);
  await assert.rejects(renderPage(EXAMPLE_DESIGN, 3, kit));
});

test("EXAMPLE_DESIGN renders with sensible ink", async () => {
  const [page] = await renderDesign(EXAMPLE_DESIGN, kit);
  const { width, height } = pageDots(EXAMPLE_DESIGN, EXAMPLE_DESIGN.pages[0]);
  assert.deepEqual([page.width, page.height], [width, height]);
  const fraction = page.ink / (width * height);
  assert.ok(fraction > 0.05 && fraction < 0.35, `ink fraction ${fraction}`);
  assert.ok(inkIn(page, 37 * 8, 19 * 8, 45 * 8, 27 * 8) > 800, "qr");
  assert.ok(inkIn(page, 3 * 8, 3 * 8, 33 * 8, 12 * 8) > 800, "title");
});

test("filters on a gradient", () => {
  const w = 96;
  const h = 48;
  const gray = ramp(w, h);
  const side = (mode, extra = {}) => leftRight(applyFilter(gray, w, h, { mode, ...extra }), w, h);

  for (const style of ["floyd", "atkinson", "ordered"]) {
    const [l, r] = side("dither", { style });
    assert.ok(l > r * 2 && r > 0, `dither ${style}: ${l} vs ${r}`);
  }
  const [tl, tr] = side("threshold", { level: 128 });
  assert.equal(tl, 48 * 48);
  assert.equal(tr, 0);
  assert.equal(applyFilter(gray, w, h, { mode: "threshold", invert: true })[0], 0);
  const [hl, hr] = side("halftone", { cellMm: 1 });
  assert.ok(hl > hr * 3 && hr >= 0 && hl > 0, `halftone ${hl} vs ${hr}`);

  // A black square on white: edges and outline trace its boundary, not its inside.
  const square = new Float32Array(64 * 64).fill(255);
  for (let y = 16; y < 48; y++) for (let x = 16; x < 48; x++) square[y * 64 + x] = 0;
  const filled = 32 * 32;
  const edges = applyFilter(square, 64, 64, { mode: "edges" });
  const outline = applyFilter(square, 64, 64, { mode: "outline", lineMm: 0.25 });
  for (const [name, bits] of [["edges", edges], ["outline", outline]]) {
    const ink = bits.reduce((a, b) => a + b, 0);
    assert.ok(ink > 100 && ink < filled / 2, `${name} ink ${ink}`);
    assert.equal(bits[32 * 64 + 32], 0, `${name}: inside stays empty`);
  }
  const thick = applyFilter(square, 64, 64, { mode: "outline", lineMm: 0.75 }).reduce((a, b) => a + b, 0);
  assert.ok(thick > outline.reduce((a, b) => a + b, 0) * 2, "lineMm sets the stroke width");
  assert.throws(() => applyFilter(gray, w, h, { mode: "nope" }));
});

test("designFromArtwork sizes the label", () => {
  const pm = designFromArtwork({ kind: "image", src: "x.png" }, { aspect: 2 });
  assert.deepEqual(pm.size, { widthMm: 48, heightMm: 24 });
  assert.equal(pm.pages[0].elements[0].w, 48);
  assert.equal(designFromArtwork({ kind: "text", text: "hi" }, { heightMm: 20 }).size.heightMm, 20);
  assert.equal(designFromArtwork({ kind: "text", text: "hi" }).size.heightMm, 30);
  assert.equal(designFromArtwork({ kind: "image", src: "x" }, { aspect: 100 }).size.heightMm, 5);
  const hp = designFromArtwork({ kind: "image", src: "x.png" }, { printer: "hp6", aspect: 5, heightMm: 40 });
  assert.deepEqual(hp.size, { widthMm: 36, heightMm: 12 });
  assert.equal(hp.pages[0].elements[0].fit, "contain");
  const filtered = designFromArtwork({ kind: "image", src: "x" }, { filter: { mode: "edges" } });
  assert.equal(filtered.pages[0].elements[0].filter.mode, "edges");
});

test("renders the same in a second run (deterministic)", async () => {
  const a = await renderDesign(EXAMPLE_DESIGN, kit);
  const b = await renderDesign(EXAMPLE_DESIGN, kit);
  assert.deepEqual(a[0].bits, b[0].bits);
});

test("freehand paths stretch to their box when viewW/viewH are set", async () => {
  const design = (w) => normalizeDesign({
    version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 20 },
    pages: [{ id: "p", elements: [{ id: "d", type: "path", x: 2, y: 2, w, h: 4, viewW: 10, viewH: 4, d: "M0 2L10 2", strokeMm: 0.5 }] }],
  });
  const inkColumns = (page) => {
    const cols = new Set();
    for (let i = 0; i < page.bits.length; i++) if (page.bits[i]) cols.add(i % page.width);
    return Math.max(...cols) - Math.min(...cols);
  };
  const [narrow] = await renderDesign(design(10), kit);
  const [wide] = await renderDesign(design(30), kit);
  assert.ok(inkColumns(wide) > inkColumns(narrow) * 2.5, "the stroke spans the wider box");
});
