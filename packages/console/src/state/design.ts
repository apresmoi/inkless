// Pure edits on the design document. Every function returns a new design.
import { clampLength, newId, retargetDesign, type Design, type Element, type Page, type PrinterId } from "inkless";

export type Size = { w: number; h: number };
export type AddKind = "text" | "image" | "shape" | "qr" | "barcode" | "line";

const round = (value: number, step = 0.1) => Math.round(value / step) * step;

export const PRINTER_NAMES: Record<PrinterId, string> = { pm290: "PM290", hp6: "HP6-C", jd166: "JD-166" };

/** Label/page heights offered per printer; roll and A4 printers also take any length. */
export const SIZE_PRESETS: Record<PrinterId, number[]> = { pm290: [30, 48], hp6: [], jd166: [297, 279, 148] };

export function pageSize(design: Design, page: Page): Size {
  const h = design.printer !== "hp6" ? page.heightMm ?? design.size.heightMm : design.size.heightMm;
  return { w: design.size.widthMm, h };
}

function mapPage(design: Design, pageIndex: number, fn: (page: Page) => Page): Design {
  return { ...design, pages: design.pages.map((page, i) => (i === pageIndex ? fn(page) : page)) };
}

const mapElements = (design: Design, pageIndex: number, fn: (elements: Element[]) => Element[]) =>
  mapPage(design, pageIndex, (page) => ({ ...page, elements: fn(page.elements) }));

export const updateElement = (design: Design, pageIndex: number, id: string, patch: Partial<Element>) =>
  mapElements(design, pageIndex, (els) => els.map((el) => (el.id === id ? ({ ...el, ...patch } as Element) : el)));

export const addElement = (design: Design, pageIndex: number, el: Element) => mapElements(design, pageIndex, (els) => [...els, el]);

export const removeElement = (design: Design, pageIndex: number, id: string) => removeElements(design, pageIndex, [id]);

export const removeElements = (design: Design, pageIndex: number, ids: string[]) =>
  mapElements(design, pageIndex, (els) => els.filter((el) => !ids.includes(el.id)));

export const moveElements = (design: Design, pageIndex: number, ids: string[], dx: number, dy: number) =>
  mapElements(design, pageIndex, (els) => els.map((el) => (ids.includes(el.id) ? ({ ...el, x: round(el.x + dx), y: round(el.y + dy) } as Element) : el)));

export type Edge = "left" | "center" | "right" | "top" | "middle" | "bottom";

/**
 * Line up elements. One element lines up with the label's margin box; several
 * line up with the box around all of them.
 */
export function alignElements(design: Design, pageIndex: number, ids: string[], edge: Edge, label: Size, marginMm = 0): Design {
  const els = design.pages[pageIndex].elements.filter((el) => ids.includes(el.id));
  if (!els.length) return design;
  const box = els.length === 1
    ? { x: marginMm, y: marginMm, r: label.w - marginMm, b: label.h - marginMm }
    : { x: Math.min(...els.map((e) => e.x)), y: Math.min(...els.map((e) => e.y)), r: Math.max(...els.map((e) => e.x + e.w)), b: Math.max(...els.map((e) => e.y + e.h)) };
  const place = (el: Element): Partial<Element> => {
    switch (edge) {
      case "left": return { x: round(box.x) };
      case "center": return { x: round((box.x + box.r - el.w) / 2) };
      case "right": return { x: round(box.r - el.w) };
      case "top": return { y: round(box.y) };
      case "middle": return { y: round((box.y + box.b - el.h) / 2) };
      case "bottom": return { y: round(box.b - el.h) };
    }
  };
  return mapElements(design, pageIndex, (all) => all.map((el) => (ids.includes(el.id) ? ({ ...el, ...place(el) } as Element) : el)));
}

/** Round to the grid when snapping is on. */
export const snapTo = (value: number, gridMm: number | undefined) => (gridMm ? Math.round(value / gridMm) * gridMm : value);

/** Elements whose box touches a rectangle (mm), for drag-to-select. */
export function elementsInRect(els: Element[], r: { x: number; y: number; w: number; h: number }): string[] {
  return els.filter((el) => el.x <= r.x + r.w && el.x + el.w >= r.x && el.y <= r.y + r.h && el.y + Math.max(el.h, 0.1) >= r.y).map((el) => el.id);
}

/** step +1 brings the element one layer up (drawn later), -1 one layer down. */
export function moveLayer(design: Design, pageIndex: number, id: string, step: 1 | -1) {
  return mapElements(design, pageIndex, (els) => {
    const from = els.findIndex((el) => el.id === id);
    const to = from + step;
    if (from < 0 || to < 0 || to >= els.length) return els;
    const next = [...els];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  });
}

/** Change the label/page length (PM290 and JD-166). Pages with their own length keep their own. */
export function setLength(design: Design, pageIndex: number, heightMm: number): Design {
  const h = clampLength(heightMm, design.printer);
  if (design.pages[pageIndex]?.heightMm !== undefined) return mapPage(design, pageIndex, (page) => ({ ...page, heightMm: h }));
  return { ...design, size: { ...design.size, heightMm: h } };
}

export function addPage(design: Design): Design {
  return { ...design, pages: [...design.pages, { id: newId("page"), elements: [] }] };
}

export function removePage(design: Design, pageIndex: number): Design {
  if (design.pages.length < 2) return design;
  return { ...design, pages: design.pages.filter((_, i) => i !== pageIndex) };
}

/** A new element of a kind, centred on the label. */
export function newElement(kind: AddKind, label: Size, image?: { src: string; aspect: number }): Element {
  const box = (w: number, h: number) => {
    const bw = round(Math.min(w, label.w - 4));
    const bh = round(Math.min(h, label.h - 4));
    return { id: newId(kind), x: round((label.w - bw) / 2), y: round((label.h - bh) / 2), w: bw, h: bh };
  };
  const square = Math.min(14, label.w - 4, label.h - 4);
  switch (kind) {
    case "text": return { ...box(30, Math.min(8, label.h / 2)), type: "text", text: "Text", font: "sans", weight: 700 };
    case "shape": return { ...box(16, 10), type: "shape", shape: "rect", strokeMm: 0.4 };
    case "line": return { ...box(label.w - 6, 0), h: 0, y: round(label.h / 2), type: "shape", shape: "line", strokeMm: 0.3 };
    case "qr": return { ...box(square, square), type: "qr", value: "https://github.com/apresmoi/inkless" };
    case "barcode": return { ...box(36, 10), type: "barcode", value: "INKLESS-001" };
    case "image": {
      const aspect = image?.aspect ?? 1;
      const w = Math.min(label.w * 0.6, (label.h - 4) * aspect);
      return { ...box(w, w / aspect), type: "image", src: image?.src ?? "", fit: "contain", filter: { mode: "dither", style: "atkinson" } };
    }
  }
}

/** Fit an element inside the label (keeping its shape) and centre it. */
export function fitElement(el: Element, label: Size, marginMm = 2): Element {
  const scale = Math.min((label.w - 2 * marginMm) / el.w, (label.h - 2 * marginMm) / el.h, 1);
  const w = round(el.w * scale);
  const h = round(el.h * scale);
  return { ...el, id: newId(el.type), w, h, x: round((label.w - w) / 2), y: round((label.h - h) / 2) };
}

/** The same design on another printer, scaled to fit; notes say what may not survive. */
export const retarget = retargetDesign;

/**
 * A freehand stroke as a path element. Points are mm on the label; the curve
 * runs through the midpoints between samples so a shaky hand reads smooth.
 */
export function freehandElement(points: { x: number; y: number }[], strokeMm: number): Element | null {
  const kept = points.filter((p, i) => i === 0 || Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) >= 0.25);
  if (!kept.length) return null;
  const minX = Math.min(...kept.map((p) => p.x));
  const minY = Math.min(...kept.map((p) => p.y));
  const w = Math.max(0.5, Math.max(...kept.map((p) => p.x)) - minX);
  const h = Math.max(0.5, Math.max(...kept.map((p) => p.y)) - minY);
  const f = (v: number) => Number(v.toFixed(2));
  const pts = kept.map((p) => ({ x: f(p.x - minX), y: f(p.y - minY) }));
  let d = `M${pts[0].x} ${pts[0].y}`;
  if (pts.length === 1) d += `L${f(pts[0].x + 0.01)} ${pts[0].y}`; // a tap leaves a dot
  for (let i = 1; i < pts.length - 1; i++) {
    d += `Q${pts[i].x} ${pts[i].y} ${f((pts[i].x + pts[i + 1].x) / 2)} ${f((pts[i].y + pts[i + 1].y) / 2)}`;
  }
  if (pts.length > 1) d += `L${pts.at(-1)!.x} ${pts.at(-1)!.y}`;
  return { id: newId("draw"), type: "path", x: f(minX), y: f(minY), w: f(w), h: f(h), viewW: f(w), viewH: f(h), d, strokeMm };
}

export function elementName(el: Element): string {
  switch (el.type) {
    case "text": return el.text.split("\n").filter(Boolean).join(" ").trim() || "Empty text";
    case "image": return "Image";
    case "shape": return { rect: "Rectangle", ellipse: "Ellipse", line: "Line" }[el.shape];
    case "qr": return `QR · ${el.value}`;
    case "barcode": return `Barcode · ${el.value}`;
    case "path": return el.viewW ? "Drawing" : "Piece";
  }
}

export function elementDetail(el: Element): string {
  if (el.type === "text") return el.sizePt ? `${el.sizePt} pt` : "fit";
  if (el.type === "image") return el.filter?.mode ?? "dither";
  return "";
}

export const ELEMENT_ICONS: Record<Element["type"], string> = { text: "T", image: "▦", shape: "◻", qr: "▣", barcode: "|||", path: "◇" };
