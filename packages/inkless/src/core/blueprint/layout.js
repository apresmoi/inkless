// @ts-check
// Pieces -> labels. Pieces are packed: a label with room left takes the next
// piece, either way round. A piece too big for one label is split into a grid of tiles,
// with a dashed cut line and triangles at each cut to line the labels up, or,
// on the roll, butted edge to edge: the blank paper beside the print counts as
// part of the piece, and match lines cross every seam.
import { area, bounds, clipOutline, clipRing, clipSegment, inside, lerp, spans } from "./geometry.js";

/** @typedef {import("./index.js").Part} Part @typedef {import("./geometry.js").Point} Point @typedef {import("./geometry.js").Rect} Rect */
/** @typedef {{ part: Part, hint: string, cross: boolean }} Piece  hint: caption words; cross: draw the model's centre axis */
/**
 * One tile of a piece: loose (w x h of elements from 0, 0, packed anywhere) or
 * fixed to its own label (`page`, elements already where they print).
 * @typedef {{ id: string, name: string, part: string, turned: boolean, w?: number, h?: number, elements?: any[],
 *   page?: { heightMm: number | undefined, box: { x: number, y: number, w: number, h: number }, elements: any[] } }} Item
 */

const GAP_MM = 2; // clear paper between packed pieces
const PT_MM = 0.3528;
const LINE_MM = 0.5; // the outline to trace
const THIN_MM = 0.25; // ribs, folds, crosses and cut marks
const PM290 = { printer: "pm290", width: 48, margin: 1.5, band: 3, minWindow: 6, idMm: 4.5, idPt: 9, captionPt: 6, noteMm: 2.4, notePt: 6 };
/**
 * The labels a blueprint can use. The roll has no fixed height: each label
 * is as long as its piece (up to maxHeight). margin: the default clear paper kept
 * around the pieces (settings.marginMm), except where a split piece butts the next label.
 * @type {Record<import("./index.js").LabelId, { printer: "pm290" | "hp6" | "jd166", width: number, margin: number, height?: number, maxHeight?: number, edges?: number[], band: number, minWindow: number, idMm: number, idPt: number, captionPt: number, noteMm: number, notePt: number }>}
 */
export const LABELS = {
  // edges: blank paper beside the print as the label reads, [left, right] or [left, right, top, bottom],
  // measured from all-black prints on 2026-12-06 (PM290/HP6-C) and 2026-12-07 (JD-166: 1 mm each side on 210 mm A4).
  roll: { ...PM290, maxHeight: 500, edges: [2, 3.5] },
  "48x48": { ...PM290, height: 48 },
  "48x30": { ...PM290, height: 30 },
  hp6: { printer: "hp6", width: 36, margin: 1.5, height: 12, edges: [3, 1.5, 0.5, 1.5], band: 2.2, minWindow: 0, idMm: 3.4, idPt: 7, captionPt: 5, noteMm: 2, notePt: 5 },
  a4: { printer: "jd166", width: 208, margin: 10, height: 297, edges: [1, 1], band: 4, minWindow: 10, idMm: 6, idPt: 12, captionPt: 8, noteMm: 3, notePt: 7 },
};

/** The room for a piece on one label: width and height in mm. @param {keyof typeof LABELS} label @param {number} [margin] */
export function labelArea(label, margin = LABELS[label].margin) {
  const L = LABELS[label], M = margin;
  return [L.width - 2 * M, (L.height ?? L.maxHeight) - 2 * M - L.band];
}

const r2 = (n) => Math.round(n * 100) / 100;
/** Start of a box `size` long kept within 0..room: tiles butted to the label's edge leave no margin to spill into. */
const onLabel = (at, size, room) => Math.min(Math.max(at, 0), Math.max(0, room - size));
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

/**
 * Match lines for the seam between sheet x = g0 and g1 (the blank paper
 * between two butted labels), along `length`: square ticks and diagonals that
 * cross it, so the labels line up when every line runs straight across.
 * Sheet coordinates; `swap` gives the same for a seam at y = g0..g1.
 */
function matchLines(g0, g1, length, swap = false, reach = 3) {
  const lines = [], run = g1 - g0 + 2 * reach;
  for (let t = 2; t < length - 1; t += 6) lines.push([[g0 - reach, t], [g1 + reach, t]]);
  for (let t = 5 - run; t < length - 5; t += 12) lines.push([[g0 - reach, t], [g1 + reach, t + run]]);
  return swap ? lines.map((line) => line.map(([a, b]) => [b, a])) : lines;
}

/**
 * Split `len` mm of sheet over labels that each print `room` mm on this axis.
 * Cut: equal stretches, centred. Butted (gap = blank paper between two prints):
 * inner edges print to the label's edge and the gap counts as sheet.
 * @returns {{ x0: number, x1: number, at: number }[]}  each stretch and where it starts on its label
 */
function stretches(len, room, gap, margin) {
  if (gap === null) {
    const k = Math.ceil(len / (room - 2 * margin) - 1e-9), t = len / k;
    return Array.from({ length: k }, (_, i) => ({ x0: i * t, x1: i === k - 1 ? len : (i + 1) * t, at: (room - t) / 2 }));
  }
  const k = Math.ceil((len + 2 * margin + gap) / (room + gap) - 1e-9);
  if (k === 1) return [{ x0: 0, x1: len, at: (room - len) / 2 }];
  const first = margin + (k * (room + gap) - gap - 2 * margin - len) / 2, out = [];
  for (let i = 0, x = 0; i < k; i++) {
    const at = i === 0 ? first : 0, x1 = i === k - 1 ? len : x + room - at;
    out.push({ x0: x, x1, at });
    x = x1 + gap;
  }
  return out;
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
 * A piece's tiles. A tile whose edges butt other labels keeps its own label
 * (its position on that label matters); every other tile is a loose block,
 * captioned underneath, that `layout` packs onto labels with other blocks.
 * @param {Piece} piece @param {Required<import("./index.js").BlueprintSettings>} s @param {boolean} [turn]  force the quarter turn
 * @returns {Item[]}
 */
function pieceItems({ part, hint, cross }, s, turn) {
  const L = LABELS[s.label], M = s.marginMm;
  const b = bounds(part.polygons), w = b.x1 - b.x0, h = b.y1 - b.y0;
  // Butted labels print to their edges but lose the blank paper between prints;
  // between rows that is the caption band too.
  const butt = s.join === "edge" && L.edges;
  const gapX = butt ? L.edges[0] + L.edges[1] : null;
  const gapY = butt && L.height && L.edges.length === 4 ? L.edges[2] + L.edges[3] + L.band : null;
  const roomY = (L.height ?? L.maxHeight) - L.band;
  const grid = (sw, sh) => [stretches(sw, L.width, gapX, M).length, stretches(sh, roomY, gapY, M).length];
  const count = (sw, sh) => grid(sw, sh)[0] * grid(sw, sh)[1];
  // The sheet: the piece with y down, origin at its top-left, maybe turned a quarter.
  const turned = turn ?? count(h, w) < count(w, h);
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

  const across = stretches(W, L.width, gapX, M), down = stretches(H, roomY, gapY, M);
  const cols = across.length, rows = down.length, n = cols * rows;
  const longest = Math.max(...down.map((d) => d.x1 - d.x0));
  const pageH = L.height ?? Math.ceil((Math.max(longest, L.minWindow) + 2 * M + L.band) * 8) / 8;
  if (!L.height) for (const d of down) d.at = (pageH - L.band - (d.x1 - d.x0)) / 2; // the roll grows to fit: centre in it
  const buttX = gapX !== null && cols > 1, buttY = gapY !== null && rows > 1;
  const loose = !buttX && !buttY; // nothing butts: every tile can go anywhere
  const seams = [
    ...(buttX ? across.slice(1).flatMap((next, c) => matchLines(across[c].x1, next.x0, H)) : []),
    ...(buttY ? down.slice(1).flatMap((next, r) => matchLines(down[r].x1, next.x0, W, true)) : []),
  ];
  /** @type {Item[]} */
  const items = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const k = r * cols + c + 1, pageId = n > 1 ? `${part.id}-${k}` : part.id;
    const ox = loose ? 0 : across[c].at, oy = loose ? 0 : down[r].at;
    const rect = { x0: across[c].x0, x1: across[c].x1, y0: down[r].x0, y1: down[r].x1 };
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
    const seamsHere = clipped(seams);
    if (seamsHere.length) elements.push(path("match", local(seamsHere), { strokeMm: THIN_MM }));
    // Text stays on the tile; a fixed tile's text also stays on its label.
    const roomW = loose ? tileW : L.width, roomH = loose ? tileH : pageH - L.band;
    notes.forEach(({ text, at }, i) => {
      if (at[0] < rect.x0 || at[0] > rect.x1 || at[1] < rect.y0 || at[1] > rect.y1) return;
      const nw = text.length * L.noteMm * 0.62 + 0.6;
      elements.push({
        id: `${pageId}-edge${i + 1}`, type: "text", text, font: "mono", weight: 700, sizePt: L.notePt, align: "center",
        x: r2(onLabel(ox + fitIn(at[0] - rect.x0, nw, tileW), nw, roomW)), y: r2(onLabel(oy + fitIn(at[1] - rect.y0, L.noteMm, tileH), L.noteMm, roomH)), w: r2(nw), h: L.noteMm,
        ...(s.fill === "solid" ? { invert: true } : {}),
      });
    });
    const sides = { left: c > 0, right: c < cols - 1, top: r > 0, bottom: r < rows - 1 };
    // Butted seams need no cut line: their match lines do the lining up.
    const cuts = { left: sides.left && !buttX, right: sides.right && !buttX, top: sides.top && !buttY, bottom: sides.bottom && !buttY };
    if (Object.values(cuts).some(Boolean)) elements.push(path("marks", pathData(cutMarks(tileW, tileH, cuts)), { strokeMm: THIN_MM }));

    const idX = (idBox.x0 + idBox.x1) / 2, idY = (idBox.y0 + idBox.y1) / 2;
    if (idX >= rect.x0 && idX <= rect.x1 && idY >= rect.y0 && idY <= rect.y1) {
      elements.push({
        id: `${pageId}-name`, type: "text", text: part.id, font: "mono", weight: 700, sizePt: L.idPt, align: "center",
        x: r2(onLabel(ox + fitIn(idX - rect.x0, idW, tileW), idW, roomW)), y: r2(onLabel(oy + fitIn(idY - rect.y0, L.idMm, tileH), L.idMm, roomH)), w: r2(idW), h: L.idMm,
        ...(s.fill === "solid" ? { invert: true } : {}),
      });
    }
    const join = Object.entries({ left: "<", right: ">", top: "^", bottom: "v" }).filter(([side]) => sides[side]).map(([, arrow]) => arrow).join(" ");
    const name = n > 1 ? `${part.id} ${k}/${n}` : part.id;
    const caption = [name, s.printer !== "hp6" && hint, join && `join ${join}`].filter(Boolean).join(" · ");
    const captionW = Math.min(L.width - 2 * M, caption.length * L.captionPt * PT_MM * 0.62 + 0.5);
    // A loose tile carries its caption right under it; a fixed one on its label's band.
    const at = loose ? { x: 0, y: r2(tileH) } : { x: M, y: r2(pageH - M - L.band) };
    elements.push({ id: `${pageId}-caption`, type: "text", text: caption, font: "mono", sizePt: L.captionPt, align: "left", ...at, w: r2(captionW), h: L.band });
    const box = { id: part.id, x: ox, y: oy, w: tileW, h: tileH };
    if (loose) {
      const ext = (key, size) => Math.max(...elements.map((el) => el[key] + el[size]));
      items.push({ id: pageId, name, part: part.id, turned, w: ext("x", "w"), h: ext("y", "h"), elements });
    } else items.push({ id: pageId, name, part: part.id, turned, page: { heightMm: L.height ? undefined : pageH, box, elements } });
  }
  return items;
}

/**
 * A label being filled: its free rectangles (maximal rectangles, each block
 * keeps GAP_MM clear on its right and below) and what sits on it.
 */
class Sheet {
  /** @param {number} width @param {number} height  the label's size @param {number} margin */
  constructor(width, height, margin) {
    this.height = height;
    /** @type {Rect[]} */
    this.free = [{ x0: margin, y0: margin, x1: width - margin + GAP_MM, y1: height - margin + GAP_MM }];
    /** @type {{ id: string, page: string, name: string, x: number, y: number, w: number, h: number }[]} */
    this.boxes = [];
    /** @type {any[]} */
    this.elements = [];
    this.heightMm = /** @type {number | undefined} */ (undefined);
  }

  /** Lowest, then leftmost, spot for a w x h block, or null. */
  spot(w, h) {
    let best = null;
    for (const f of this.free) {
      if (f.x1 - f.x0 < w + GAP_MM - 1e-6 || f.y1 - f.y0 < h + GAP_MM - 1e-6) continue;
      if (!best || f.y0 + h < best.y + h - 1e-6 || (Math.abs(f.y0 - best.y) < 1e-6 && f.x0 < best.x)) best = { x: f.x0, y: f.y0 };
    }
    return best;
  }

  /** Mark a rectangle as used. @param {Rect} used */
  take(used) {
    const out = [];
    for (const f of this.free) {
      if (used.x0 >= f.x1 || used.x1 <= f.x0 || used.y0 >= f.y1 || used.y1 <= f.y0) { out.push(f); continue; }
      if (used.x0 > f.x0) out.push({ ...f, x1: used.x0 });
      if (used.x1 < f.x1) out.push({ ...f, x0: used.x1 });
      if (used.y0 > f.y0) out.push({ ...f, y1: used.y0 });
      if (used.y1 < f.y1) out.push({ ...f, y0: used.y1 });
    }
    const holds = (a, b) => a.x0 <= b.x0 && a.y0 <= b.y0 && a.x1 >= b.x1 && a.y1 >= b.y1;
    this.free = out.filter((f, i) => !out.some((g, j) => j !== i && holds(g, f) && (!holds(f, g) || j < i)));
  }

  /** Put elements on the label, moved by dx, dy. */
  add(item, elements, dx, dy, box) {
    this.boxes.push({ ...box, id: item.part, page: item.id, name: item.name });
    for (const el of elements) this.elements.push({ ...el, x: r2(el.x + dx), y: r2(el.y + dy) });
    for (const el of elements) this.take({ x0: el.x + dx, y0: el.y + dy, x1: el.x + dx + el.w + GAP_MM, y1: el.y + dy + el.h + GAP_MM });
  }
}

/**
 * Every piece on labels, packed: whenever a label has room left, the next
 * piece goes there instead of on a label of its own.
 * @param {Piece[]} pieces @param {Required<import("./index.js").BlueprintSettings>} s
 * @returns {{ design: import("../design/index.js").Design, tiled: string[], butted: boolean }}
 */
export function layout(pieces, s) {
  const L = LABELS[s.label], M = s.marginMm, height = L.height ?? L.maxHeight;
  const perPiece = pieces.map((piece) => pieceItems(piece, s));
  /** @type {Sheet[]} */
  const sheets = [];
  /** @type {{ item: Item, turns: Item[] }[]} */
  const loose = [];
  perPiece.forEach((items, i) => {
    for (const item of items) {
      if (!item.page) {
        // A whole piece can lie either way; let the packer pick.
        const other = items.length === 1 ? pieceItems(pieces[i], s, !item.turned) : [];
        loose.push({ item, turns: other.length === 1 && !other[0].page ? [item, other[0]] : [item] });
        continue;
      }
      const sheet = new Sheet(L.width, item.page.heightMm ?? height, M);
      sheet.heightMm = item.page.heightMm;
      sheet.add(item, item.page.elements, 0, 0, item.page.box);
      sheets.push(sheet);
    }
  });
  loose.sort((a, b) => b.item.h - a.item.h || b.item.w - a.item.w);
  for (const { item, turns } of loose) {
    let placed = null;
    for (const sheet of sheets) {
      for (const turn of turns) {
        const at = sheet.spot(turn.w, turn.h);
        if (at && (!placed || at.y + turn.h < placed.at.y + placed.turn.h - 1e-6)) placed = { sheet, turn, at };
      }
      if (placed) break;
    }
    if (!placed) {
      const sheet = new Sheet(L.width, height, M);
      sheets.push(sheet);
      const turn = turns.reduce((a, t) => (t.h < a.h ? t : a)); // a fresh roll label grows less this way
      placed = { sheet, turn, at: sheet.spot(turn.w, turn.h) ?? { x: M, y: M } };
    }
    const { sheet, turn, at } = placed;
    const piece = turn.elements[0];
    sheet.add(turn, turn.elements, at.x, at.y, { x: at.x + piece.x, y: at.y + piece.y, w: piece.w, h: piece.h });
  }
  const byId = (a, b) => a.page.localeCompare(b.page, "en", { numeric: true });
  const pages = sheets.map((sheet) => {
    sheet.boxes.sort(byId);
    // The roll is cut to fit what is on it.
    const heightMm = L.height ? undefined
      : sheet.heightMm ?? Math.ceil((Math.max(L.minWindow + L.band + M, ...sheet.elements.map((el) => el.y + el.h)) + M) * 8) / 8;
    return {
      id: sheet.boxes[0].page,
      name: sheet.boxes.map((box) => box.name).join(", "),
      parts: sheet.boxes.map(({ id, x, y, w, h }) => ({ id, x: r2(x), y: r2(y), w: r2(w), h: r2(h) })),
      ...(heightMm === undefined ? {} : { heightMm }),
      elements: sheet.elements,
    };
  });
  const size = { widthMm: L.width, heightMm: L.height ?? Math.max(...pages.map((p) => p.heightMm ?? 0)) };
  return {
    design: { version: 1, title: "3D pen blueprint", printer: s.printer, size, pages, blueprint: { ...s } },
    tiled: pieces.filter((_, i) => perPiece[i].length > 1).map(({ part }) => part.id),
    butted: s.join === "edge" && Boolean(L.edges),
  };
}
