// @ts-check
// Move a design to another printer: every page scaled to fit the new label and centred.
import { DOTS_PER_MM, PRINTER_SIZES, normalizeDesign } from "../design/index.js";

const round = (value, step = 0.1) => Math.round(value / step) * step;
const toDots = (mm) => Math.round(mm * DOTS_PER_MM) / DOTS_PER_MM;

/** A variable-length label/sheet height, kept on the printer's limits and whole dots. */
export const clampLength = (mm, printer = "pm290") => {
  const spec = printer === "jd166" ? PRINTER_SIZES.jd166 : PRINTER_SIZES.pm290;
  return toDots(Math.min(spec.maxHeightMm, Math.max(spec.minHeightMm, mm)));
};

/**
 * The same design on another printer. Notes say what may not survive the shrink.
 * @param {import("../design/index.js").Design} design
 * @param {import("../design/index.js").PrinterId} printer
 * @returns {{ design: import("../design/index.js").Design, notes: string[] }}
 */
export function retargetDesign(design, printer) {
  if (printer === design.printer) return { design, notes: [] };
  const notes = new Set();
  const targetWidth = PRINTER_SIZES[printer].widthMm;
  const pages = design.pages.map((page) => {
    const from = { w: design.size.widthMm, h: design.printer !== "hp6" ? page.heightMm ?? design.size.heightMm : design.size.heightMm };
    const to = printer === "hp6"
      ? { w: 36, h: 12 }
      : { w: targetWidth, h: clampLength((from.h * targetWidth) / from.w, printer) };
    const s = Math.min(to.w / from.w, to.h / from.h);
    const ox = (to.w - from.w * s) / 2;
    const oy = (to.h - from.h * s) / 2;
    const elements = page.elements.map((el) => {
      const next = { ...el, x: round(ox + el.x * s), y: round(oy + el.y * s), w: round(el.w * s), h: round(el.h * s) };
      if (next.type === "text" && next.sizePt) next.sizePt = round(next.sizePt * s, 0.5);
      if ((next.type === "shape" || next.type === "path") && next.strokeMm) next.strokeMm = Math.max(0.15, round(next.strokeMm * s, 0.05));
      if (s < 1 && next.type === "qr" && next.w < 10) notes.add("QR gets small and may not scan");
      if (s < 1 && next.type === "text" && (next.sizePt ? next.sizePt < 6 : next.h < 2.5)) notes.add("Small text gets hard to read");
      if (s !== 1 && next.type === "path" && !next.viewW) notes.add("Pieces change size");
      return next;
    });
    return { ...page, heightMm: printer !== "hp6" ? to.h : undefined, elements };
  });
  const first = pages[0]?.heightMm ?? 12;
  const next = normalizeDesign({
    ...design,
    printer,
    size: printer === "hp6" ? { widthMm: 36, heightMm: 12 } : { widthMm: targetWidth, heightMm: first },
    pages: pages.map((page) => ({ ...page, heightMm: page.heightMm === first ? undefined : page.heightMm })),
  });
  return { design: next, notes: [...notes] };
}
