// @ts-check
// Designs on the Node side: reading them, printing every page, previews.
import { formatPageList } from "../core/pages.js";
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve, extname } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { normalizeDesign } from "../core/design/schema.js";
import { renderDesign, designFromArtwork } from "../core/design/render.js";
import { getPrinter } from "../core/printers/index.js";
import { runSession } from "../core/session.js";
import { isImage, readStdin } from "./artwork.js";
import { kit } from "./kit.js";

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
const MIN_INK = 80;

/** Local image files named in a design become data URLs, so any viewer can show them. */
export async function inlineImages(design, baseDir = process.cwd()) {
  for (const page of design.pages) {
    for (const el of page.elements) {
      if (el.type !== "image" || /^(data|https?):/i.test(el.src)) continue;
      const path = resolve(baseDir, el.src);
      const bytes = await readFile(path).catch(() => {
        throw new Error(`image ${el.src} not found (looked for ${path})`);
      });
      el.src = `data:${MIME[extname(path).toLowerCase()] ?? "image/png"};base64,${bytes.toString("base64")}`;
    }
  }
  return design;
}

/** A design file, or null when the path is not one. */
export async function readDesignFile(input) {
  if (!(await stat(input).then((s) => s.isFile(), () => false))) return null;
  const bytes = await readFile(input);
  if (bytes[0] === 0 || isImage(bytes)) return null;
  let json;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (json?.version !== 1) return null;
  return inlineImages(normalizeDesign(json), dirname(resolve(input)));
}

/**
 * A design file, an image file, "-" (stdin) or text, as a design.
 * @param {string} input
 * @param {{ printer?: "pm290" | "hp6", filter?: object, invert?: boolean, sizeMm?: { width: number, height: number }, widthMm?: number }} [options]
 *   filter and invert shape plain artwork only; a design file is used as written.
 */
export async function designFor(input, { printer, filter, invert, sizeMm, widthMm } = {}) {
  const design = input === "-" ? null : await readDesignFile(input);
  if (design) return design;
  const bytes = input === "-" ? await readStdin() : await stat(input).then((s) => (s.isFile() ? readFile(input) : null), () => null);
  let art, aspect;
  if (bytes && isImage(bytes)) {
    const image = await loadImage(bytes);
    aspect = image.width / image.height;
    art = { kind: "image", src: `data:${MIME[extname(input).toLowerCase()] ?? "image/png"};base64,${bytes.toString("base64")}` };
  } else if (bytes?.includes(0)) {
    throw new Error(`${input} is neither an image nor text`);
  } else {
    art = { kind: "text", text: bytes ? bytes.toString("utf8") : input.replace(/\\n/g, "\n") };
  }
  const made = designFromArtwork(art, { printer, aspect, filter: art.kind === "image" ? filter : undefined, heightMm: sizeMm?.height });
  if (sizeMm) made.size = { widthMm: sizeMm.width, heightMm: sizeMm.height };
  else if (widthMm) made.size.widthMm = widthMm;
  const [element] = made.pages[0].elements;
  element.w = made.size.widthMm;
  element.h = made.size.heightMm;
  if (invert && art.kind === "text") element.invert = true;
  return normalizeDesign(made);
}

/** Render every page of a design to the dots the printer will burn. */
export const renderPages = (design) => renderDesign(normalizeDesign(design), kit);

/**
 * Print the rendered pages of a design, one label each, over one connection.
 * @returns {Promise<number>} labels printed
 */
/**
 * Print the chosen labels (all by default) in one connection. If one fails, the
 * error says which printed and which are left (error.printed, error.remaining,
 * 0-based), so only those need printing again.
 * @param {{ only?: number[] } & Record<string, any>} options
 */
export async function printPages(design, pages, { openTransport, address, name, ble = false, density, onStatus, log = () => {}, only }) {
  const printer = getPrinter(design.printer);
  const order = only ?? pages.map((_, i) => i);
  for (const i of order) {
    if (pages[i].ink < MIN_INK) throw new Error(`label ${i + 1} is almost empty (${pages[i].ink} black dots); nothing sent`);
  }
  const printed = [];
  const transport = await openTransport({ printer, address, name, ble });
  try {
    log(`connected to ${transport.info?.name || printer.name} ${transport.info?.address ?? ""}`.trim());
    for (const i of order) {
      const job = printer.buildJob({ ...pages[i], density: design.density ?? density ?? printer.density({}), feedMm: design.feedMm });
      try {
        // One hello per link. Before each later label, give the printer the pause it
        // needs after finishing one, or it silently drops the next job.
        if (printed.length) await new Promise((resolve) => setTimeout(resolve, printer.settleMs ?? 0));
        await runSession({ transport, printer, job, hello: printed.length === 0, onStatus: onStatus && ((m) => onStatus(order.length > 1 ? `label ${i + 1}: ${m}` : m)) });
      } catch (error) {
        const remaining = order.slice(order.indexOf(i));
        throw Object.assign(new Error(
          `${order.length > 1 ? `label ${i + 1}: ` : ""}${error.message}` +
          (printed.length ? `. Printed ${printed.length === 1 ? "label" : "labels"} ${formatPageList(printed)}; labels ${formatPageList(remaining)} are left` : ""),
        ), { printed, remaining });
      }
      printed.push(i);
    }
  } finally {
    await transport.close();
  }
  return printed.length;
}
