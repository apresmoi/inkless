// @ts-check
// Mesh -> flat pieces. A plane cuts every shell, the cuts are joined into
// regions, and each region becomes a piece. Slotted pieces get interlocking
// slots where an X piece crosses a Y piece, like an egg crate.
import { chain, inside, outline, regions, simplify, spans } from "./geometry.js";

/** @typedef {import("./index.js").Part} Part @typedef {import("./geometry.js").Ring} Ring */
/** @typedef {ReturnType<typeof import("./mesh.js").shells>} Shells */

const AXIS = { x: 0, y: 1, z: 2 };
/** Which model axes become the piece's [u, v]: see Part in index.js. */
const PLANE_AXES = { x: [1, 2], y: [0, 2], z: [0, 1] };
const CLEARANCE_MM = 0.2; // slot width = pen line + this
const OPEN_MM = 1; // slots run this far past the edge so they open cleanly

const clean = (/** @type {Ring[]} */ rings) => rings.map((r) => simplify(r)).filter((r) => r.length >= 3);

/** Segments where the plane `axis = offset` cuts a triangle soup, in plane coordinates. */
function cut(p, axis, offset) {
  const a = AXIS[axis], [du, dv] = PLANE_AXES[axis], out = [];
  for (let t = 0; t < p.length; t += 9) {
    const pts = [];
    for (let e = 0; e < 3; e++) {
      const i = t + e * 3, j = t + ((e + 1) % 3) * 3, di = p[i + a] - offset, dj = p[j + a] - offset;
      // A vertex on the plane counts as above it, so every crossing is found once.
      if ((di >= 0) === (dj >= 0)) continue;
      const k = di / (di - dj);
      pts.push([p[i + du] + (p[j + du] - p[i + du]) * k, p[i + dv] + (p[j + dv] - p[i + dv]) * k]);
    }
    if (pts.length === 2) out.push(pts);
  }
  return out;
}

/**
 * The regions where a plane cuts the model, each `[outer, ...holes]`.
 * @param {Shells} shells @param {"x" | "y" | "z"} axis @param {number} offset @param {number} minWidth
 */
export function section(shells, axis, offset, minWidth) {
  const a = AXIS[axis];
  const shapes = shells
    .filter((s) => offset >= s.min[a] && offset <= s.max[a])
    .map((s) => clean(chain(cut(s.positions, axis, offset))))
    .filter((rings) => rings.length);
  const rings = shapes.length > 1 ? clean(outline(shapes, (pt) => shapes.some((r) => inside(r, pt)))) : shapes.flat();
  return regions(rings, minWidth);
}

/** `count` planes spread evenly across [lo, hi], none on the ends. */
export const planes = (lo, hi, count) => Array.from({ length: count }, (_, i) => lo + ((i + 1) * (hi - lo)) / (count + 1));

/**
 * Pieces for one family of parallel planes, numbered in order.
 * @param {Shells} shells @param {"x" | "y" | "z"} axis @param {number[]} offsets
 * @param {string} letter @param {(i: number) => string} label @param {number} minWidth
 * @returns {Part[]}
 */
export function family(shells, axis, offsets, letter, label, minWidth) {
  const parts = offsets.flatMap((offsetMm, i) => section(shells, axis, offsetMm, minWidth).map((polygons, k, all) => ({
    name: all.length > 1 ? `${label(i)}, piece ${k + 1}` : label(i),
    polygons,
    slots: [],
    plane: { axis, offsetMm },
  })));
  return parts.map((part, i) => ({ id: `${letter}${i + 1}`, ...part }));
}

/** Overlap of two sorted lists of [lo, hi] stretches. */
function overlap(a, b) {
  const out = [];
  for (const [a0, a1] of a) for (const [b0, b1] of b) if (Math.min(a1, b1) > Math.max(a0, b0)) out.push([Math.max(a0, b0), Math.min(a1, b1)]);
  return out;
}

/**
 * Cut interlocking slots where X pieces cross Y pieces. They meet along a
 * vertical line; X pieces are slotted from the top down to the middle of the
 * shared height, Y pieces from the bottom up, so each Y slides down onto the
 * X pieces. Returns which pieces lock together.
 * @param {Part[]} xs @param {Part[]} ys @param {number} penMm
 * @returns {{ x: string, y: string }[]}
 */
export function addSlots(xs, ys, penMm) {
  const w = penMm + CLEARANCE_MM, joints = [];
  for (const x of xs) for (const y of ys) {
    // On an X piece u is the model's y; on a Y piece u is the model's x.
    const alongX = spans(x.polygons, 0, y.plane.offsetMm), alongY = spans(y.polygons, 0, x.plane.offsetMm);
    for (const [lo, hi] of overlap(alongX, alongY)) {
      if (hi - lo < 2 * penMm) continue;
      const mid = (lo + hi) / 2;
      const top = alongX.find(([a, b]) => a <= mid && b >= mid)[1], bottom = alongY.find(([a, b]) => a <= mid && b >= mid)[0];
      x.slots.push({ x: y.plane.offsetMm - w / 2, y: mid, w, h: top - mid });
      y.slots.push({ x: x.plane.offsetMm - w / 2, y: bottom, w, h: mid - bottom });
      joints.push({ x: x.id, y: y.id });
    }
  }
  for (const part of xs) part.polygons = cutSlots(part, 1);
  for (const part of ys) part.polygons = cutSlots(part, -1);
  return joints;
}

/** The piece with its slots removed; `open` is 1 when slots open at the top, -1 at the bottom. */
function cutSlots(part, open) {
  if (!part.slots.length) return part.polygons;
  const rects = part.slots.map(({ x, y, w, h }) => {
    const y0 = open < 0 ? y - OPEN_MM : y, y1 = open > 0 ? y + h + OPEN_MM : y + h;
    return [[[x, y0], [x + w, y0], [x + w, y1], [x, y1]]];
  });
  const shapes = [part.polygons, ...rects];
  const rings = clean(outline(shapes, (pt) => inside(part.polygons, pt) && !rects.some((r) => inside(r, pt))));
  // A slot can nip off a sliver at a narrow tip; keep the piece itself.
  return regions(rings, 0)[0] ?? part.polygons;
}
