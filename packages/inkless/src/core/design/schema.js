// @ts-check
// The inkless design document: what the console edits, what agents write with
// `inkless console show`, and what `inkless print design.json` renders.
// Units are millimetres, origin top-left of the label as it reads. 8 dots/mm.

/**
 * @typedef {"pm290" | "hp6" | "jd166"} PrinterId
 *
 * @typedef {object} ImageFilter  How an image becomes black and white.
 * @property {"dither" | "threshold" | "edges" | "outline" | "halftone"} mode
 *   dither: error diffusion / ordered; threshold: one cut-off; edges: edge
 *   detection lines; outline: traced shapes drawn as strokes ("vectorize");
 *   halftone: round dots of varying size.
 * @property {"floyd" | "atkinson" | "ordered"} [style]  for mode "dither"
 * @property {number} [level]       0..255 cut-off, default 128
 * @property {number} [brightness]  -255..255, default 0
 * @property {number} [contrast]    -255..255, default 0
 * @property {number} [gamma]       default 1
 * @property {boolean} [invert]
 * @property {number} [lineMm]      stroke width for edges/outline, default 0.25
 * @property {number} [cellMm]      dot pitch for halftone, default 1
 *
 * @typedef {object} BaseElement
 * @property {string} id
 * @property {number} x  mm
 * @property {number} y  mm
 * @property {number} w  mm
 * @property {number} h  mm
 * @property {number} [rotation]  degrees clockwise around the element centre
 * @property {boolean} [invert]   draw white on black inside the box
 * @property {string} [template]  text, qr and barcode filled from a format: the
 *   original text with {{key}} placeholders (see core/formats)
 *
 * @typedef {BaseElement & { type: "text", text: string, font?: "sans" | "serif" | "mono" | "display",
 *   sizePt?: number, weight?: 400 | 700, align?: "left" | "center" | "right", lineHeight?: number }} TextElement
 *   sizePt: 1 pt = 0.3528 mm. If omitted the text is fitted to the box.
 * @typedef {BaseElement & { type: "image", src: string, fit?: "contain" | "cover" | "stretch", filter?: ImageFilter }} ImageElement
 *   src: a data: URL or http(s) URL (the CLI also accepts a file path).
 * @typedef {BaseElement & { type: "shape", shape: "rect" | "ellipse" | "line", strokeMm?: number, fill?: boolean, radiusMm?: number }} ShapeElement
 * @typedef {BaseElement & { type: "qr", value: string }} QrElement
 * @typedef {BaseElement & { type: "barcode", value: string }} BarcodeElement  Code 128
 * @typedef {BaseElement & { type: "path", d: string, strokeMm?: number, fill?: boolean, viewW?: number, viewH?: number }} PathElement
 *   d: SVG path data in millimetres relative to the element's x/y. Blueprint parts use it.
 *   viewW/viewH: the size d was drawn at; when set, d stretches to the box (freehand drawings).
 * @typedef {TextElement | ImageElement | ShapeElement | QrElement | BarcodeElement | PathElement} Element
 *
 * @typedef {object} Page  One printed label.
 * @property {string} id
 * @property {string} [name]
 * @property {number} [heightMm]  overrides design.size.heightMm for this page (PM290 roll only)
 * @property {Element[]} elements
 *
 * @typedef {object} Design
 * @property {1} version
 * @property {string} [title]
 * @property {PrinterId} printer
 * @property {{ widthMm: number, heightMm: number }} size  HP6-C is always 36 x 12
 * @property {Page[]} pages
 * @property {object} [blueprint]  settings that produced the pages, see core/blueprint
 * @property {number} [density]  printer density override
 * @property {number} [feedMm]  PM290: blank paper after each label so it clears the tear edge (default 12)
 * @property {{ id: string, name: string, fields: { key: string, label: string, example: string }[], values: Record<string, string> }} [format]
 *   the label format this design was filled from, and the values used
 * @property {{ gridMm?: number, showGrid?: boolean, snap?: boolean, marginMm?: number }} [guides]
 *   editor aids only (grid over the label, snapping, margin box); printing ignores them
 */

export const DOTS_PER_MM = 8;
export const PT_TO_MM = 0.3528;

export const PRINTER_SIZES = {
  pm290: { widthMm: 48, minHeightMm: 5, maxHeightMm: 500, defaultHeightMm: 30 },
  hp6: { widthMm: 36, heightMm: 12 },
  jd166: { widthMm: 208, minHeightMm: 10, maxHeightMm: 500, defaultHeightMm: 297 },
};

let counter = 0;
export const newId = (prefix = "el") => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

/** Fill defaults and fix the size for the printer. Throws on anything unusable. */
export function normalizeDesign(input) {
  if (!input || typeof input !== "object") throw new Error("design: not an object");
  const printer = input.printer === "hp6" ? "hp6" : input.printer === "jd166" ? "jd166" : "pm290";
  const spec = PRINTER_SIZES[printer];
  const size = printer === "hp6"
    ? { widthMm: 36, heightMm: 12 }
    : {
        widthMm: Math.min(spec.widthMm, Math.max(spec.minHeightMm, Number(input.size?.widthMm) || spec.widthMm)),
        heightMm: Math.min(spec.maxHeightMm, Math.max(spec.minHeightMm, Number(input.size?.heightMm) || spec.defaultHeightMm)),
      };
  const pages = Array.isArray(input.pages) && input.pages.length ? input.pages : [{ id: "page-1", elements: [] }];
  return {
    ...input,
    version: 1,
    printer,
    size,
    pages: pages.map((page, i) => ({
      ...page,
      id: page.id ?? `page-${i + 1}`,
      elements: (page.elements ?? []).map((el) => {
        if (!el || typeof el.type !== "string") throw new Error(`design: page ${i + 1} has an element without a type`);
        return { ...el, id: el.id ?? newId(el.type) };
      }),
    })),
  };
}

/** A blank label for a printer. */
export function emptyDesign(printer = "pm290") {
  return normalizeDesign({ version: 1, printer, title: "Untitled label", pages: [{ id: "page-1", elements: [] }] });
}

/** Page size in dots. */
export function pageDots(design, page) {
  const heightMm = design.printer !== "hp6" ? page.heightMm ?? design.size.heightMm : design.size.heightMm;
  return { width: Math.round(design.size.widthMm * DOTS_PER_MM), height: Math.round(heightMm * DOTS_PER_MM) };
}

/** An example used by docs, tests and the console's "new label". */
export const EXAMPLE_DESIGN = normalizeDesign({
  version: 1,
  title: "Parts bin",
  printer: "pm290",
  size: { widthMm: 48, heightMm: 30 },
  pages: [{
    id: "page-1",
    elements: [
      { id: "title", type: "text", x: 3, y: 3, w: 30, h: 9, text: "M3 SCREWS\n12 MM", font: "sans", weight: 700 },
      { id: "sub", type: "text", x: 3, y: 13, w: 42, h: 3, text: "socket head · stainless", font: "mono", sizePt: 7 },
      { id: "rule", type: "shape", shape: "line", x: 3, y: 17, w: 42, h: 0, strokeMm: 0.3 },
      { id: "date", type: "text", x: 3, y: 19, w: 26, h: 7, text: "BIN 07\nSHELF B", font: "mono", weight: 700 },
      { id: "qr", type: "qr", x: 37, y: 19, w: 8, h: 8, value: "https://github.com/apresmoi/inkless" },
    ],
  }],
});
