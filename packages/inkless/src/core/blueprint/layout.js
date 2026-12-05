// @ts-check
// Pieces -> labels. Each piece gets its own label, turned a quarter if that
// saves labels. A piece too big for one label is split into a grid of tiles,
// with a dashed cut line and triangles at each cut to line the labels up.
import { area, bounds, clipOutline, clipRing, clipSegment, inside, lerp, spans } from "./geometry.js";

/** @typedef {import("./index.js").Part} Part @typedef {import("./geometry.js").Point} Point @typedef {import("./geometry.js").Rect} Rect */
/** @typedef {{ part: Part, hint: string, cross: boolean }} Piece  hint: caption words; cross: draw the model's centre axis */

const MARGIN_MM = 1.5;
const LINE_MM = 0.5; // the outline to trace
const THIN_MM = 0.25; // ribs, folds, crosses and cut marks
const PM290 = { printer: "pm290", width: 48, band: 3, minWindow: 6, idMm: 4.5, idPt: 9, captionPt: 6, noteMm: 2.4, notePt: 6 };
/**
 * The labels a blueprint can use. The roll has no fixed height: each label
 * is as long as its piece (up to maxHeight).
 * @type {Record<import("./index.js").LabelId, { printer: "pm290" | "hp6", width: number, height?: number, maxHeight?: number, band: number, minWindow: number, idMm: number, idPt: number, captionPt: number, noteMm: number, notePt: number }>}
 */
export const LABELS = {
  roll: { ...PM290, maxHeight: 500 },
  "48x48": { ...PM290, height: 48 },
  "48x30": { ...PM290, height: 30 },
  hp6: { printer: "hp6", width: 36, height: 12, band: 2.2, minWindow: 0, idMm: 3.4, idPt: 7, captionPt: 5, noteMm: 2, notePt: 5 },
};

/** The room for a piece on one label: width and height in mm. @param {keyof typeof LABELS} label */
export function labelArea(label) {
  const L = LABELS[label];
  return [L.width - 2 * MARGIN_MM, (L.height ?? L.maxHeight) - 2 * MARGIN_MM - L.band];
}

const r2 = (n) => Math.round(n * 100) / 100;
const near = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

/** SVG path data for polylines; one that ends where it starts is closed. @param {Point[][]} lines */
function pathData(lines) {
  return lines.map((pts) => {
    const closed = pts.length > 2 && near(pts[0], pts[pts.length - 1]);
    const body = (closed ? pts.slice(0, -1) : pts).map((p, i) => `${i ? "L" : "M"}${r2(p[0])} ${r2(p[1])}`).join("");
    return closed ? `${body}Z` : body;
  }).join("");
}

/** A point well inside the piece for its name: the centroid, or the middle of the widest stretch through it. */
function labelPoint(polygons) {
  const outer = polygons[0];
  let a = 0, cx = 0, cy = 0;
  outer.forEach((p, i) => {
    const q = outer[(i + 1) % outer.length], f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  });
  const c = [cx / (3 * a), cy / (3 * a)];
  if (inside(polygons, c)) return c;
  const widest = spans(polygons, 1, c[1]).sort((s, t) => t[1] - t[0] - (s[1] - s[0]))[0];
  return widest ? [(widest[0] + widest[1]) / 2, c[1]] : outer[0];
}

/** Level ribs `spacing` apart across the piece, centred, clipped to it. */
function ribLines(polygons, spacing, minLen) {
  const b = bounds(polygons), mid = (b.y0 + b.y1) / 2, lines = [];
  for (let v = mid - Math.floor((mid - b.y0) / spacing) * spacing; v < b.y1; v += spacing) {
    for (const [u0, u1] of spans(polygons, 1, v)) if (u1 - u0 > minLen) lines.push([[u0, v], [u1, v]]);
  }
  return lines;
}

/** Segment ab without the part inside rect. @param {Point[]} seg @param {Rect} rect */
function around([a, b], rect) {
  const t = clipSegment(a, b, rect);
  if (!t) return [[a, b]];
  return [[0, t[0]], [t[1], 1]].filter(([s, e]) => e - s > 1e-6).map(([s, e]) => [lerp(a, b, s), lerp(a, b, e)]);
}

/** Dashes along ab. @param {Point} a @param {Point} b */
function dashes(a, b, on = 1, off = 1) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), out = [];
  for (let d = 0; d < len; d += on + off) out.push([lerp(a, b, d / len), lerp(a, b, Math.min(d + on, len) / len)]);
  return out;
}

/**
 * Dashed cut lines and alignment triangles (tip on the cut) for a tile of
 * size w x h; `sides` says which edges were cut.
 */
function cutMarks(w, h, sides) {
  const edges = [
    sides.left && { a: [0, 0], b: [0, h], inward: [1, 0] },
    sides.right && { a: [w, 0], b: [w, h], inward: [-1, 0] },
    sides.top && { a: [0, 0], b: [w, 0], inward: [0, 1] },
    sides.bottom && { a: [0, h], b: [w, h], inward: [0, -1] },
  ].filter(Boolean);
  return edges.flatMap(({ a, b, inward }) => {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), across = [inward[1], inward[0]];
    const triangles = (len > 6 ? [0.2, 0.8] : [0.5]).map((f) => {
      const tip = lerp(a, b, f), base = (s) => [tip[0] + inward[0] + across[0] * 0.7 * s, tip[1] + inward[1] + across[1] * 0.7 * s];
      return [tip, base(1), base(-1), tip];
    });
    return [...dashes(a, b), ...triangles];
  });
}

/** A triangle shrunk toward its incentre by `d` on every side, so filled faces keep a white fold line between them. */
function inset(tri, d) {
  const sides = tri.map((p, i) => Math.hypot(...[0, 1].map((k) => tri[(i + 2) % 3][k] - tri[(i + 1) % 3][k])));
  const sum = sides[0] + sides[1] + sides[2], r = (2 * Math.abs(area(tri))) / sum;
  if (r < 2 * d) return tri;
  const c = [0, 1].map((k) => tri.reduce((acc, p, i) => acc + p[k] * sides[i], 0) / sum), f = (r - d) / r;
  return tri.map((p) => [c[0] + (p[0] - c[0]) * f, c[1] + (p[1] - c[1]) * f]);
}

/**
 * @param {Piece} piece @param {Required<import("./index.js").BlueprintSettings>} s
 * @returns {import("../design/schema.js").Page[]}
 */
function piecePages({ part, hint, cross }, s) {
  const L = LABELS[s.label], [areaW, areaH] = labelArea(s.label);
  const b = bounds(part.polygons), w = b.x1 - b.x0, h = b.y1 - b.y0;
  const grid = (sw, sh) => [Math.ceil(sw / areaW - 1e-9), Math.ceil(sh / areaH - 1e-9)];
  const count = (sw, sh) => grid(sw, sh)[0] * grid(sw, sh)[1];
  // The sheet: the piece with y down, origin at its top-left, maybe turned a quarter.
  const turned = count(h, w) < count(w, h);
  const toSheet = turned ? (p) => [b.y1 - p[1], b.x1 - p[0]] : (p) => [p[0] - b.x0, b.y1 - p[1]];
  const [W, H] = turned ? [h, w] : [w, h];
  const rings = part.polygons.map((ring) => ring.map(toSheet));

  const [cx, cy] = toSheet(labelPoint(part.polygons)), idW = Math.max(8, part.id.length * 2.3 + 2);
  const fitIn = (c, size, room) => (size >= room ? (room - size) / 2 : Math.min(Math.max(c - size / 2, 0), room - size));
  const idBox = { x0: fitIn(cx, idW, W), y0: fitIn(cy, L.idMm, H) };
  Object.assign(idBox, { x1: idBox.x0 + idW, y1: idBox.y0 + L.idMm });

  const ribs = s.fill === "ribs" && !part.faces ? ribLines(part.polygons, s.ribSpacingMm, s.penMm).flatMap((seg) => around(seg.map(toSheet), idBox)) : [];
  const axis = cross && 0 >= b.x0 && 0 <= b.x1 && 0 >= b.y0 && 0 <= b.y1
    ? [[[-1.5, 0], [1.5, 0]], [[0, -1.5], [0, 1.5]]].map((seg) => seg.map(toSheet))
    : [];
  // Nets: ridge folds as thin lines, valley folds dashed; filled nets show folds as white gaps instead.
  const folds = s.fill === "solid" ? [] : (part.folds ?? []).flatMap((seg, i) => {
    const [a, b2] = seg.map(toSheet);
    return part.valleys?.[i] ? dashes(a, b2, 1.2, 0.8) : [[a, b2]];
  });
  const solidRings = s.fill === "solid" && part.faces ? part.faces.map((tri) => inset(tri, 0.2).map(toSheet)) : rings;
  const notes = (part.notes ?? []).map((note) => ({ text: note.text, at: toSheet(note.at) }));

  const [cols, rows] = grid(W, H), tw = W / cols, th = H / rows, n = cols * rows;
  const pageH = L.height ?? Math.ceil((Math.max(th, L.minWindow) + 2 * MARGIN_MM + L.band) * 8) / 8;
  const ox = (L.width - tw) / 2, oy = MARGIN_MM + (pageH - 2 * MARGIN_MM - L.band - th) / 2;
  const pages = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const k = r * cols + c + 1, pageId = n > 1 ? `${part.id}-${k}` : part.id;
    const rect = { x0: c * tw, x1: c === cols - 1 ? W : (c + 1) * tw, y0: r * th, y1: r === rows - 1 ? H : (r + 1) * th };
    const tileW = rect.x1 - rect.x0, tileH = rect.y1 - rect.y0;
    const local = (/** @type {Point[][]} */ lines) => pathData(lines.map((pts) => pts.map((p) => [p[0] - rect.x0, p[1] - rect.y0])));
    const clipped = (/** @type {Point[][]} */ segs) => segs.flatMap(([a, b2]) => {
      const t = clipSegment(a, b2, rect);
      return t ? [[lerp(a, b2, t[0]), lerp(a, b2, t[1])]] : [];
    });
    const path = (name, d, extra) => ({ id: `${pageId}-${name}`, type: "path", x: r2(ox), y: r2(oy), w: r2(tileW), h: r2(tileH), d, ...extra });
    const shape = s.fill === "solid"
      ? solidRings.map((ring) => clipRing(ring, rect)).filter((ring) => ring.length > 2).map((ring) => [...ring, ring[0]])
      : rings.flatMap((ring) => clipOutline(ring, rect));
    const elements = [path("piece", local(shape), s.fill === "solid" ? { fill: true } : { strokeMm: LINE_MM })];
    const ribsHere = clipped(ribs), axisHere = clipped(axis), foldsHere = clipped(folds);
    if (ribsHere.length) elements.push(path("ribs", local(ribsHere), { strokeMm: THIN_MM }));
    if (axisHere.length) elements.push(path("cross", local(axisHere), { strokeMm: THIN_MM }));
    if (foldsHere.length) elements.push(path("folds", local(foldsHere), { strokeMm: THIN_MM }));
    notes.forEach(({ text, at }, i) => {
      if (at[0] < rect.x0 || at[0] > rect.x1 || at[1] < rect.y0 || at[1] > rect.y1) return;
      const nw = text.length * L.noteMm * 0.62 + 0.6;
      elements.push({
        id: `${pageId}-edge${i + 1}`, type: "text", text, font: "mono", weight: 700, sizePt: L.notePt, align: "center",
        x: r2(ox + fitIn(at[0] - rect.x0, nw, tileW)), y: r2(oy + fitIn(at[1] - rect.y0, L.noteMm, tileH)), w: r2(nw), h: L.noteMm,
        ...(s.fill === "solid" ? { invert: true } : {}),
      });
    });
    const sides = { left: c > 0, right: c < cols - 1, top: r > 0, bottom: r < rows - 1 };
    if (n > 1) elements.push(path("marks", pathData(cutMarks(tileW, tileH, sides)), { strokeMm: THIN_MM }));

    const idX = (idBox.x0 + idBox.x1) / 2, idY = (idBox.y0 + idBox.y1) / 2;
    if (idX >= rect.x0 && idX <= rect.x1 && idY >= rect.y0 && idY <= rect.y1) {
      elements.push({
        id: `${pageId}-name`, type: "text", text: part.id, font: "mono", weight: 700, sizePt: L.idPt, align: "center",
        x: r2(ox + fitIn(idX - rect.x0, idW, tileW)), y: r2(oy + fitIn(idY - rect.y0, L.idMm, tileH)), w: r2(idW), h: L.idMm,
        ...(s.fill === "solid" ? { invert: true } : {}),
      });
    }
    const join = Object.entries({ left: "<", right: ">", top: "^", bottom: "v" }).filter(([side]) => sides[side]).map(([, arrow]) => arrow).join(" ");
    const caption = [`${part.id} ${k}/${n}`, s.printer === "pm290" && hint, join && `join ${join}`].filter(Boolean).join(" · ");
    elements.push({
      id: `${pageId}-caption`, type: "text", text: caption, font: "mono", sizePt: L.captionPt, align: "left",
      x: MARGIN_MM, y: r2(pageH - MARGIN_MM - L.band), w: L.width - 2 * MARGIN_MM, h: L.band,
    });
    pages.push({ id: pageId, name: `${part.id} ${k}/${n}`, ...(L.height ? {} : { heightMm: pageH }), elements });
  }
  return pages;
}

/**
 * Every piece on labels.
 * @param {Piece[]} pieces @param {Parameters<typeof piecePages>[1]} s
 * @returns {{ design: import("../design/schema.js").Design, tiled: string[] }}
 */
export function layout(pieces, s) {
  const perPiece = pieces.map((piece) => piecePages(piece, s));
  const pages = perPiece.flat();
  const L = LABELS[s.label];
  const size = { widthMm: L.width, heightMm: L.height ?? Math.max(...pages.map((p) => p.heightMm ?? 0)) };
  return {
    design: { version: 1, title: "3D pen blueprint", printer: s.printer, size, pages, blueprint: { ...s } },
    tiled: pieces.filter((_, i) => perPiece[i].length > 1).map(({ part }) => part.id),
  };
}
