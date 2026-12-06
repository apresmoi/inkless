// @ts-check
// Mesh -> flat pieces. A plane cuts every shell, the cuts are joined into
// regions, and each region becomes a piece. Where two pieces cross they get
// interlocking slots, like an egg crate.
import { chain, inside, outline, regions, shrink, simplify, spans } from "./geometry.js";

/** @typedef {import("./index.js").Part} Part @typedef {import("./index.js").Frame} Frame @typedef {import("./geometry.js").Ring} Ring @typedef {import("./geometry.js").Point} Point */
/** @typedef {ReturnType<typeof import("./mesh.js").shells>} Shells */

const CLEARANCE_MM = 0.2; // slot width = pen line + this
const OPEN_MM = 1; // slots run this far past the edge so they open cleanly

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const clean = (/** @type {Ring[]} */ rings) => rings.map((r) => simplify(r)).filter((r) => r.length >= 3);

/** The plane `axis = offset` (u, v as in Part), or the vertical half plane at `deg` around Z (u: out from the axis). */
export const axisFrame = (/** @type {"x" | "y" | "z"} */ axis, offset) => /** @type {Frame} */ ({
  x: { origin: [offset, 0, 0], u: [0, 1, 0], v: [0, 0, 1] },
  y: { origin: [0, offset, 0], u: [1, 0, 0], v: [0, 0, 1] },
  z: { origin: [0, 0, offset], u: [1, 0, 0], v: [0, 1, 0] },
}[axis]);
export const finFrame = (deg) => {
  const a = (deg * Math.PI) / 180;
  return /** @type {Frame} */ ({ origin: [0, 0, 0], u: [Math.cos(a), Math.sin(a), 0], v: [0, 0, 1] });
};

/** Segments where the frame's plane cuts a triangle soup, in plane coordinates. @param {Float32Array} p @param {Frame} f */
function cut(p, f) {
  const n = cross(f.u, f.v), d0 = dot(f.origin, n), out = [];
  const at = (i, j, k) => {
    const q = [p[i] + (p[j] - p[i]) * k - f.origin[0], p[i + 1] + (p[j + 1] - p[i + 1]) * k - f.origin[1], p[i + 2] + (p[j + 2] - p[i + 2]) * k - f.origin[2]];
    return [dot(q, f.u), dot(q, f.v)];
  };
  for (let t = 0; t < p.length; t += 9) {
    const d = [0, 3, 6].map((o) => p[t + o] * n[0] + p[t + o + 1] * n[1] + p[t + o + 2] * n[2] - d0), pts = [];
    for (let e = 0; e < 3; e++) {
      const e1 = (e + 1) % 3;
      // A vertex on the plane counts as above it, so every crossing is found once.
      if ((d[e] >= 0) === (d[e1] >= 0)) continue;
      pts.push(at(t + e * 3, t + e1 * 3, d[e] / (d[e] - d[e1])));
    }
    if (pts.length === 2) out.push(pts);
  }
  return out;
}

/** Does the plane pass through the shell's box? */
function touches(shell, f) {
  const n = cross(f.u, f.v), d0 = dot(f.origin, n);
  let lo = Infinity, hi = -Infinity;
  for (let c = 0; c < 8; c++) {
    const d = dot([0, 1, 2].map((a) => ((c >> a) & 1 ? shell.max[a] : shell.min[a])), n) - d0;
    lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  return lo <= 0 && hi >= 0;
}

/**
 * The regions where a plane cuts the model, each `[outer, ...holes]`.
 * @param {Shells} shells @param {Frame} frame @param {number} minWidth
 * @param {number} [fromU]  keep only the side where u >= fromU (fins)
 */
export function section(shells, frame, minWidth, fromU) {
  const solid = shells.filter((s) => touches(s, frame)).map((s) => clean(chain(cut(s.positions, frame)))).filter((rings) => rings.length);
  const half = fromU === undefined || !solid.length ? [] : [[[[fromU, -1e4], [1e4, -1e4], [1e4, 1e4], [fromU, 1e4]]]];
  const shapes = [...solid, ...half];
  const rings = shapes.length > 1 ? clean(outline(shapes, (pt) => (!half.length || pt[0] >= fromU) && solid.some((r) => inside(r, pt)))) : shapes.flat();
  return regions(rings, minWidth);
}

/** `count` values spread evenly across [lo, hi], none on the ends. */
export const planes = (lo, hi, count) => Array.from({ length: count }, (_, i) => lo + ((i + 1) * (hi - lo)) / (count + 1));

/**
 * Pieces for a list of planes, numbered in order.
 * @param {Shells} shells @param {Frame[]} frames @param {string} letter @param {(i: number) => string} label
 * @param {number} minWidth @param {number} [fromU] @param {number} [inset]  shrink every piece by this much (inner supports)
 * @returns {Part[]}
 */
export function family(shells, frames, letter, label, minWidth, fromU, inset = 0) {
  const cut = (frame) => {
    const found = section(shells, frame, minWidth, fromU);
    return inset ? found.flatMap((region) => shrink(region, inset)).filter((r) => regions(r, minWidth).length) : found;
  };
  const parts = frames.flatMap((frame, i) => cut(frame).map((polygons, k, all) => ({
    name: all.length > 1 ? `${label(i)}, piece ${k + 1}` : label(i),
    polygons,
    slots: [],
    frame,
  })));
  return parts.map((part, i) => ({ id: `${letter}${i + 1}`, ...part }));
}

/** Where the line `from + t * dir` (dir of length 1) runs inside the region, as [t0, t1] stretches. */
function along(polygons, from, dir) {
  const local = polygons.map((ring) => ring.map(([x, y]) => {
    const dx = x - from[0], dy = y - from[1];
    return [dx * dir[0] + dy * dir[1], dy * dir[0] - dx * dir[1]];
  }));
  return spans(local, 1, 0);
}

/**
 * Interlocking slots where pieces `a` and `b` cross. They meet along a line;
 * `a` is slotted from the end where t grows, `b` from the other end, each to
 * the middle of the shared stretch, so `b` slides onto `a` along the line.
 * The line is given in each piece's coordinates: a point at t = 0 and a unit
 * direction. Returns how many joints were cut.
 * @param {Part} a @param {Point} aFrom @param {Point} aDir @param {Part} b @param {Point} bFrom @param {Point} bDir @param {number} penMm
 */
export function interlock(a, aFrom, aDir, b, bFrom, bDir, penMm) {
  const sa = along(a.polygons, aFrom, aDir), sb = along(b.polygons, bFrom, bDir), w = penMm + CLEARANCE_MM;
  const at = (from, dir, t) => [from[0] + dir[0] * t, from[1] + dir[1] * t];
  let joints = 0;
  for (const [a0, a1] of sa) for (const [b0, b1] of sb) {
    const lo = Math.max(a0, b0), hi = Math.min(a1, b1);
    if (hi - lo < 2 * penMm) continue;
    const mid = (lo + hi) / 2;
    a.slots.push({ from: at(aFrom, aDir, a1), to: at(aFrom, aDir, mid), w });
    b.slots.push({ from: at(bFrom, bDir, b0), to: at(bFrom, bDir, mid), w });
    joints++;
  }
  return joints;
}

/** The piece with its slots cut out. @param {Part} part */
export function cutSlots(part) {
  if (!part.slots.length) return part.polygons;
  const rects = part.slots.map(({ from, to, w }) => {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]), d = [(to[0] - from[0]) / len, (to[1] - from[1]) / len];
    const s = [from[0] - d[0] * OPEN_MM, from[1] - d[1] * OPEN_MM], n = [-d[1] * w / 2, d[0] * w / 2];
    return [[[s[0] - n[0], s[1] - n[1]], [to[0] - n[0], to[1] - n[1]], [to[0] + n[0], to[1] + n[1]], [s[0] + n[0], s[1] + n[1]]]];
  });
  const rings = clean(outline([part.polygons, ...rects], (pt) => inside(part.polygons, pt) && !rects.some((r) => inside(r, pt))));
  // A slot can nip off a sliver at a narrow tip; keep the piece itself.
  return regions(rings, 0)[0] ?? part.polygons;
}
