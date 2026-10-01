import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRINT_WIDTH,
  BYTES_PER_ROW,
  GLYPHCSS_CELL_ASPECT,
  DEFAULT_LUMA_WEIGHTS,
  imageDataToGrayscale,
  thresholdBits,
  floydSteinbergBits,
  ditherBits,
  packRowsMsb,
  invertDitherBits,
  asciiArtDimensions,
  renderAsciiArt,
  adjustGray,
} from "../src/lib/raster.js";

test("PRINT_WIDTH/BYTES_PER_ROW match the fixed 384-dot printhead", () => {
  assert.equal(PRINT_WIDTH, 384);
  assert.equal(BYTES_PER_ROW, 48);
  assert.equal(PRINT_WIDTH / 8, BYTES_PER_ROW);
});

test("packRowsMsb packs bits MSB-first, one bit per dot", () => {
  const width = 16;
  const height = 1;
  const bits = new Uint8Array(width * height);
  bits[0] = 1; // x=0 -> byte 0, bit 0x80
  bits[7] = 1; // x=7 -> byte 0, bit 0x01
  bits[8] = 1; // x=8 -> byte 1, bit 0x80
  const packed = packRowsMsb(bits, width, height);
  assert.equal(packed.length, 2);
  assert.equal(packed[0], 0b10000001);
  assert.equal(packed[1], 0b10000000);
});

test("packRowsMsb stride is always 48 bytes/row at the print width, regardless of height", () => {
  for (const height of [1, 7, 8, 45, 240]) {
    const bits = new Uint8Array(PRINT_WIDTH * height);
    for (let i = 0; i < bits.length; i++) bits[i] = i % 3 === 0 ? 1 : 0;
    const packed = packRowsMsb(bits, PRINT_WIDTH, height);
    assert.equal(packed.length, BYTES_PER_ROW * height);
    assert.equal(packed.length % BYTES_PER_ROW, 0);
  }
});

test("packRowsMsb on a full-width row: dot 0 sets the MSB, dot 383 sets the LSB of the last byte", () => {
  const bits = new Uint8Array(PRINT_WIDTH);
  bits[0] = 1;
  bits[PRINT_WIDTH - 1] = 1;
  const packed = packRowsMsb(bits, PRINT_WIDTH, 1);
  assert.equal(packed[0] & 0x80, 0x80);
  assert.equal(packed[BYTES_PER_ROW - 1] & 0x01, 0x01);
});

test("thresholdBits: 1 = black, strictly below the level", () => {
  const gray = Float32Array.from([0, 100, 127, 128, 200, 255]);
  const bits = thresholdBits(gray, 6, 1, 128);
  assert.deepEqual(Array.from(bits), [1, 1, 1, 0, 0, 0]);
});

test("imageDataToGrayscale reduces RGBA to BT.601 luma per pixel", () => {
  const rgba = Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255]);
  const gray = imageDataToGrayscale(rgba, 2, 1);
  assert.equal(gray.length, 2);
  assert.ok(Math.abs(gray[0] - 255) < 1e-6);
  assert.ok(Math.abs(gray[1] - 0) < 1e-6);
});

test("floydSteinbergBits: uniform white stays fully white, uniform black stays fully black", () => {
  const width = 10;
  const height = 10;
  const white = new Float32Array(width * height).fill(255);
  const black = new Float32Array(width * height).fill(0);
  const whiteBits = floydSteinbergBits(white, width, height, 128);
  const blackBits = floydSteinbergBits(black, width, height, 128);
  assert.ok(whiteBits.every((b) => b === 0));
  assert.ok(blackBits.every((b) => b === 1));
});

test("floydSteinbergBits: mid-gray diffuses ink roughly evenly instead of an all-or-nothing block", () => {
  const width = 32;
  const height = 32;
  const gray = new Float32Array(width * height).fill(127);
  const bits = floydSteinbergBits(gray, width, height, 128);
  const inkRatio = bits.reduce((n, b) => n + b, 0) / bits.length;
  assert.ok(inkRatio > 0.3 && inkRatio < 0.7, `unexpected ink ratio ${inkRatio}`);
  // a genuine dither is not a solid block: some pixels differ from a plain threshold
  const plain = thresholdBits(gray, width, height, 128);
  assert.notDeepEqual(Array.from(bits), Array.from(plain));
});

test("ditherBits dispatches on method name and defaults to threshold", () => {
  const gray = Float32Array.from([0, 255]);
  const viaThreshold = ditherBits(gray, 2, 1, "threshold", 128);
  const viaDefault = ditherBits(gray, 2, 1, undefined, 128);
  const viaFs = ditherBits(gray, 2, 1, "floyd-steinberg", 128);
  assert.deepEqual(Array.from(viaThreshold), Array.from(viaDefault));
  assert.deepEqual(Array.from(viaThreshold), [1, 0]);
  assert.deepEqual(Array.from(viaFs), [1, 0]);
});

test("invertDitherBits flips every pixel and is its own inverse", () => {
  const bits = Uint8Array.from([1, 0, 1, 1, 0, 0]);
  const inverted = invertDitherBits(bits);
  assert.deepEqual(Array.from(inverted), [0, 1, 0, 0, 1, 1]);
  assert.deepEqual(Array.from(invertDitherBits(inverted)), Array.from(bits));
});

test("invertDitherBits never touches the input array", () => {
  const bits = Uint8Array.from([1, 0, 1]);
  const copy = Uint8Array.from(bits);
  invertDitherBits(bits);
  assert.deepEqual(Array.from(bits), Array.from(copy));
});

test("asciiArtDimensions.width is always exactly targetWidth, regardless of column count", () => {
  // Column counts chosen so PRINT_WIDTH doesn't divide evenly — the case
  // where the old floor(targetWidth/cols)*cols formula fell short of 384,
  // which then made packRowsMsb/buildJob's byte-length check throw at print
  // time for any ASCII art with an "unlucky" width (see raster.js's doc).
  for (const cols of [1, 3, 7, 60, 137, 200, 383, 384, 385]) {
    const line = "#".repeat(cols);
    const { width } = asciiArtDimensions(`${line}\n${line}`, PRINT_WIDTH);
    assert.equal(width, PRINT_WIDTH, `cols=${cols}`);
  }
});

test("asciiArtDimensions scales height proportionally to the (fractional) cell width", () => {
  const art = "####\n####\n####"; // 4 cols, 3 rows
  const { width, height, cellWidth } = asciiArtDimensions(art, PRINT_WIDTH);
  assert.equal(width, PRINT_WIDTH);
  assert.equal(cellWidth, PRINT_WIDTH / 4);
  assert.equal(height, Math.round(cellWidth * 3));
});

test("asciiArtDimensions output feeds packRowsMsb without a byte-length mismatch, at any column count", () => {
  for (const cols of [1, 5, 60, 137, 383]) {
    const line = "#".repeat(cols);
    const { width, height } = asciiArtDimensions(`${line}\n${line}\n${line}`, PRINT_WIDTH);
    const bits = new Uint8Array(width * height);
    const packed = packRowsMsb(bits, width, height);
    assert.equal(packed.length, BYTES_PER_ROW * height, `cols=${cols}`);
  }
});

test("asciiArtDimensions defaults to square cells (cellAspect 1) — unchanged behavior for hand-authored ASCII", () => {
  const art = "####\n####\n####\n####"; // 4 cols, 4 rows, square
  const { height, cellWidth } = asciiArtDimensions(art, PRINT_WIDTH);
  assert.equal(cellWidth, PRINT_WIDTH / 4);
  assert.equal(height, Math.round(cellWidth * 4));
});

test("asciiArtDimensions at GLYPHCSS_CELL_ASPECT doubles height vs. square cells for the same text — the wordart thin-strip fix", () => {
  const art = "########\n########\n########"; // 8 cols, 3 rows
  const square = asciiArtDimensions(art, PRINT_WIDTH, 1);
  const stretched = asciiArtDimensions(art, PRINT_WIDTH, GLYPHCSS_CELL_ASPECT);
  assert.equal(GLYPHCSS_CELL_ASPECT, 2);
  assert.equal(square.width, stretched.width); // width is never affected by cellAspect
  assert.equal(stretched.height, square.height * 2);
});

test("asciiArtDimensions cellAspect stretch still lands width exactly on targetWidth, at any column count", () => {
  for (const cols of [1, 7, 60, 137, 383]) {
    const line = "#".repeat(cols);
    const { width } = asciiArtDimensions(`${line}\n${line}`, PRINT_WIDTH, GLYPHCSS_CELL_ASPECT);
    assert.equal(width, PRINT_WIDTH, `cols=${cols}`);
  }
});

test("imageDataToGrayscale defaults to BT.601 weights (unchanged behavior)", () => {
  const rgba = Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255]);
  const gray = imageDataToGrayscale(rgba, 2, 1);
  assert.ok(Math.abs(gray[0] - 255) < 1e-6);
  assert.ok(Math.abs(gray[1] - 0) < 1e-6);
});

test("imageDataToGrayscale honors custom channel weights (tint)", () => {
  // Pure red pixel: default BT.601 weights read it as fairly dark (~76);
  // weighting red at 1 and green/blue at 0 must read it as fully bright.
  const rgba = Uint8ClampedArray.from([255, 0, 0, 255]);
  const bt601 = imageDataToGrayscale(rgba, 1, 1);
  const redOnly = imageDataToGrayscale(rgba, 1, 1, { r: 1, g: 0, b: 0 });
  assert.ok(Math.abs(bt601[0] - 255 * DEFAULT_LUMA_WEIGHTS.r) < 1e-3);
  assert.equal(redOnly[0], 255);
});

test("imageDataToGrayscale clamps an overweighted channel sum to 255", () => {
  const rgba = Uint8ClampedArray.from([200, 200, 200, 255]);
  const gray = imageDataToGrayscale(rgba, 1, 1, { r: 1, g: 1, b: 1 }); // sums to 3, not 1
  assert.equal(gray[0], 255);
});

test("adjustGray at every default is the identity — brightness 0, contrast 0, gamma 1, invert off", () => {
  const gray = Float32Array.from([0, 40, 128, 200, 255]);
  const out = adjustGray(gray, {});
  assert.deepEqual(Array.from(out), Array.from(gray));
  assert.deepEqual(Array.from(adjustGray(gray)), Array.from(gray)); // options entirely omitted too
});

test("adjustGray brightness shifts every pixel by a constant, clamped to 0..255", () => {
  const gray = Float32Array.from([0, 100, 250]);
  const out = adjustGray(gray, { brightness: 50 });
  assert.deepEqual(Array.from(out), [50, 150, 255]); // 250+50 clamps to 255
});

test("adjustGray contrast pushes values away from the 128 midpoint without moving the midpoint itself", () => {
  const gray = Float32Array.from([0, 64, 128, 192, 255]);
  const out = adjustGray(gray, { contrast: 80 });
  assert.equal(out[2], 128); // midpoint is a fixed point of the contrast formula
  assert.ok(out[0] <= gray[0]); // pushed further toward black
  assert.ok(out[4] >= gray[4]); // pushed further toward white (post-clamp)
  assert.ok(out[1] < gray[1]); // below-midpoint value pushed further down
  assert.ok(out[3] > gray[3]); // above-midpoint value pushed further up
});

test("adjustGray gamma brightens midtones for gamma > 1 and darkens them for gamma < 1, leaving 0 and 255 fixed", () => {
  const gray = Float32Array.from([0, 128, 255]);
  const brightened = adjustGray(gray, { gamma: 2.2 });
  const darkened = adjustGray(gray, { gamma: 1 / 2.2 });
  assert.equal(brightened[0], 0);
  assert.equal(brightened[2], 255);
  assert.ok(brightened[1] > gray[1]);
  assert.equal(darkened[0], 0);
  assert.equal(darkened[2], 255);
  assert.ok(darkened[1] < gray[1]);
});

test("adjustGray invert is a photographic negative applied LAST, after brightness/contrast/gamma", () => {
  const gray = Float32Array.from([0, 255]);
  assert.deepEqual(Array.from(adjustGray(gray, { invert: true })), [255, 0]);
  // Order matters: brightness +50 then invert means 0->50->205, not 0->255->205.
  const out = adjustGray(Float32Array.from([0]), { brightness: 50, invert: true });
  assert.equal(out[0], 205);
});

test("row/height relationship: N packed rows at the fixed width is exactly N * BYTES_PER_ROW bytes, the same height TSPL's SIZE math divides by 8", () => {
  const height = 45;
  const bits = new Uint8Array(PRINT_WIDTH * height).fill(1);
  const packed = packRowsMsb(bits, PRINT_WIDTH, height);
  assert.equal(packed.length, BYTES_PER_ROW * height);
  assert.equal(packed.length / BYTES_PER_ROW, height);
  assert.equal(height / 8, 5.625);
});

test("glyph output renders black marks on white stock before dithering", () => {
  const paint = [];
  const context = {
    fillStyle: "", save() {}, restore() {}, scale() {},
    fillRect() { paint.push(["stock", this.fillStyle]); },
    fillText(char) { paint.push([char, this.fillStyle]); },
  };
  const canvas = { getContext: () => context };
  renderAsciiArt(" X ", canvas);
  assert.deepEqual(paint, [["stock", "#fff"], ["X", "#000"]]);
  assert.equal(canvas.width, PRINT_WIDTH);
});
