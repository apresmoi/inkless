// @ts-check
// Move a design to another printer: every page scaled to fit the new label and centred.
import { DOTS_PER_MM, PRINTER_SIZES, normalizeDesign } from "../design/schema.js";

const round = (value, step = 0.1) => Math.round(value / step) * step;
const toDots = (mm) => Math.round(mm * DOTS_PER_MM) / DOTS_PER_MM;
const { minHeightMm, maxHeightMm } = PRINTER_SIZES.pm290;

/** A PM290 label length, kept on the roll's limits and whole dots. */
export const clampLength = (mm) => toDots(Math.min(maxHeightMm, Math.max(minHeightMm, mm)));

/**
 * The same design on another printer. Notes say what may not survive the shrink.
 * @param {import("../design/schema.js").Design} design
 * @param {import("../design/schema.js").PrinterId} printer
 * @returns {{ design: import("../design/schema.js").Design, notes: string[] }}
 */
export function retargetDesign(design, printer) {
  if (printer === design.printer) return { design, notes: [] };
  const notes = new Set();
  const pages = design.pages.map((page) => {
    const from = { w: design.size.widthMm, h: design.printer === "pm290" ? page.heightMm ?? design.size.heightMm : design.size.heightMm };
    const to = printer === "hp6" ? { w: 36, h: 12 } : { w: 48, h: clampLength((from.h * 48) / from.w) };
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
    return { ...page, heightMm: printer === "pm290" ? to.h : undefined, elements };
  });
  const first = pages[0]?.heightMm ?? 12;
  const next = normalizeDesign({
    ...design,
    printer,
    size: printer === "hp6" ? { widthMm: 36, heightMm: 12 } : { widthMm: 48, heightMm: first },
    pages: pages.map((page) => ({ ...page, heightMm: page.heightMm === first ? undefined : page.heightMm })),
  });
  return { design: next, notes: [...notes] };
}
