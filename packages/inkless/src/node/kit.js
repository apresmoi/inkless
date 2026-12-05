// @ts-check
// The canvas kit the shared design renderer needs, backed by @napi-rs/canvas.
import { readFile } from "node:fs/promises";
import { createCanvas, loadImage, Path2D } from "@napi-rs/canvas";

/** Image sources: data and http(s) URLs as usual, anything else is a file path. */
export const kit = {
  createCanvas,
  Path2D,
  loadImage: async (/** @type {string} */ src) =>
    /^(data|https?):/i.test(src) ? loadImage(src) : loadImage(await readFile(src)),
};
