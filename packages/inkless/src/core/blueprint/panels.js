// @ts-check
// Panels: the model's own surface as flat pieces, one per face (a curved face
// becomes one strip you bend), welded edge to edge over an inner frame of
// slotted supports shrunk by the pen line so the panels sit on it. Thin walls
// (up to a few pen lines thick) print as one flat surface: edge thickness
// strips and paired opposite back faces drop out while raised steps stay.
import { area, perimeter } from "./geometry.js";
import { list, slotted } from "./methods.js";
import { nets } from "./unfold.js";

/** @typedef {import("./methods.js").Input} Input @typedef {import("./methods.js").MethodResult} MethodResult */

const BEND_DEG = 25; // faces meeting flatter than this are one panel, bent
const THIN_WALL_FACTOR = 2.5; // walls up to 2.5 pen lines thick trace as one plate
const OPPOSITE_COS = -0.995; // ~174 degrees: parallel opposite faces of a wall
const BACK_COVER = 0.85; // share of a back face that must project inside the front face
const STEP_GAP_MM = 0.25; // thicker steps above the base wall thickness stay as separate layers
// Symmetric 7-point interior triangle weights (centroid, near-corners, near-edge midpoints).
const TRI_SAMPLES = [
  [1 / 3, 1 / 3, 1 / 3],
  [0.7, 0.15, 0.15], [0.15, 0.7, 0.15], [0.15, 0.15, 0.7],
  [0.45, 0.45, 0.1], [0.45, 0.1, 0.45], [0.1, 0.45, 0.45],
];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

/** Mean strip width (2 * net area / perimeter): exact thickness for edge ribbons and thin rims. */
function meanWidth(polygons) {
  const p = polygons.reduce((sum, ring) => sum + perimeter(ring), 0);
  const a = Math.abs(polygons.reduce((sum, ring) => sum + area(ring), 0));
  return p > 1e-9 ? (2 * a) / p : 0;
}

/** Orthonormal 2D basis on the plane perpendicular to unit normal n. */
function planeBasis(n) {
  const ref = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(cross(n, ref)), v = cross(n, u);
  return { u, v };
}

/** Project a group's 3D triangles into 2D basis (u, v) with per-triangle bounding boxes. */
function projectTris(members, faces, verts, u, v) {
  return members.map((f) => {
    const [a, b, c] = faces[f].map((vi) => { const p = verts[vi]; return [dot(p, u), dot(p, v)]; });
    const x0 = Math.min(a[0], b[0], c[0]) - 1e-3, x1 = Math.max(a[0], b[0], c[0]) + 1e-3;
    const y0 = Math.min(a[1], b[1], c[1]) - 1e-3, y1 = Math.max(a[1], b[1], c[1]) + 1e-3;
    return { a, b, c, x0, x1, y0, y1 };
  });
}

/** Is 2D point [x, y] inside triangle (a, b, c) (either winding), within a hair? */
function inTri(x, y, { a, b, c, x0, x1, y0, y1 }) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const s1 = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  const s2 = (c[0] - b[0]) * (y - b[1]) - (c[1] - b[1]) * (x - b[0]);
  const s3 = (a[0] - c[0]) * (y - c[1]) - (a[1] - c[1]) * (x - c[0]);
  const tol = 1e-4 * (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) + 1);
  return (s1 >= -tol && s2 >= -tol && s3 >= -tol) || (s1 <= tol && s2 <= tol && s3 <= tol);
}

/** Share of `back`'s projected area lying inside `front`'s projected triangles. */
function coverage(backMembers, frontTris, faces, verts, u, v) {
  let covered = 0, total = 0;
  for (const f of backMembers) {
    const [a, b, c] = faces[f].map((vi) => { const p = verts[vi]; return [dot(p, u), dot(p, v)]; });
    const triArea = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    if (triArea <= 1e-9) continue;
    total += triArea;
    let hits = 0;
    for (const [wa, wb, wc] of TRI_SAMPLES) {
      const px = wa * a[0] + wb * b[0] + wc * c[0], py = wa * a[1] + wb * b[1] + wc * c[1];
      if (frontTris.some((t) => inTri(px, py, t))) hits++;
    }
    covered += (triArea * hits) / TRI_SAMPLES.length;
  }
  return total > 1e-9 ? covered / total : 0;
}

/**
 * Drop thin wall edge strips (width <= thinMm) and paired opposite back faces
 * of thin walls (solid gap <= thinMm), while keeping raised steps on a base plate.
 */
function filterThinWalls(groupInfo, { verts, faces, normal }, thinMm) {
  const wide = groupInfo.filter((g) => meanWidth(g.polygons) > thinMm);
  if (!wide.length) return new Set(groupInfo.map((g) => g.index));

  const planar = [];
  for (const g of wide) {
    if (g.curved) continue;
    let nx = 0, ny = 0, nz = 0, dSum = 0, zSum = 0, wSum = 0;
    for (const f of g.members) {
      const nf = normal[f], w = Math.hypot(...nf) / 2;
      nx += nf[0]; ny += nf[1]; nz += nf[2];
      const [va, vb, vc] = faces[f].map((vi) => verts[vi]);
      zSum += ((va[2] + vb[2] + vc[2]) / 3) * w;
      wSum += w;
    }
    const n = norm([nx, ny, nz]);
    for (const f of g.members) {
      const w = Math.hypot(...normal[f]) / 2;
      dSum += dot(n, verts[faces[f][0]]) * w;
    }
    planar.push({ index: g.index, members: g.members, n, d: wSum ? dSum / wSum : 0, area: wSum, zAvg: wSum ? zSum / wSum : 0 });
  }
  planar.sort((p, q) => {
    const a = Math.abs(q.area - p.area) <= 1e-3 ? 0 : q.area - p.area;
    return a || (Math.abs(q.zAvg - p.zAvg) <= 1e-3 ? 0 : q.zAvg - p.zAvg) || (q.d - p.d) || (p.index - q.index);
  });

  const dropped = new Set();
  for (const front of planar) {
    if (dropped.has(front.index)) continue;
    /** @type {ReturnType<typeof planeBasis> | null} */
    let basis = null;
    /** @type {ReturnType<typeof projectTris> | null} */
    let frontTris = null;
    const matches = [];
    for (const back of planar) {
      if (back.index === front.index || dropped.has(back.index)) continue;
      if (dot(front.n, back.n) > OPPOSITE_COS) continue;
      const gap = front.d + back.d;
      if (gap <= 1e-3 || gap > thinMm + 1e-3 || back.area > front.area * 1.05) continue;
      if (!basis) {
        basis = planeBasis(front.n);
        frontTris = projectTris(front.members, faces, verts, basis.u, basis.v);
      }
      if (coverage(back.members, frontTris, faces, verts, basis.u, basis.v) >= BACK_COVER) {
        matches.push({ index: back.index, gap });
      }
    }
    if (!matches.length) continue;
    const minGap = Math.min(...matches.map((m) => m.gap));
    for (const m of matches) if (m.gap <= minGap + STEP_GAP_MM) dropped.add(m.index);
  }
  return new Set(wide.map((g) => g.index).filter((i) => !dropped.has(i)));
}

/** The shells as one indexed surface, vertices welded. @param {Input["solids"]} solids */
function weld(solids) {
  const verts = /** @type {number[][]} */ ([]), index = new Map(), faces = /** @type {number[][]} */ ([]);
  const at = (p, o) => {
    const key = `${p[o].toFixed(3)},${p[o + 1].toFixed(3)},${p[o + 2].toFixed(3)}`;
    if (!index.has(key)) { index.set(key, verts.length); verts.push([p[o], p[o + 1], p[o + 2]]); }
    return index.get(key);
  };
  for (const { positions: p } of solids) for (let t = 0; t < p.length; t += 9) {
    const f = [at(p, t), at(p, t + 3), at(p, t + 6)];
    if (new Set(f).size === 3) faces.push(f);
  }
  return { verts, faces };
}

/** @param {Input} input @returns {MethodResult} */
export function panels({ solids, lo, hi, s }) {
  const cos = Math.cos((BEND_DEG * Math.PI) / 180);
  const thinMm = THIN_WALL_FACTOR * s.penMm;
  const frame = slotted({ solids, lo, hi, s, inset: s.penMm, minWidth: thinMm });
  const shell = nets(weld(solids), {
    areaW: Infinity, areaH: Infinity, kind: "panel", framed: frame.pieces.length > 0,
    foldable: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] >= cos * Math.hypot(...a) * Math.hypot(...b),
    keep: (groupInfo, mesh) => filterThinWalls(groupInfo, mesh, thinMm),
  });
  const steps = [
    ...(frame.pieces.length ? [{ text: `Build the inner frame from ${list(frame.pieces.map((p) => p.part.id))}: it sits a pen line inside the surface.`, parts: frame.pieces.map((p) => p.part.id) }, ...frame.steps] : []),
    ...shell.steps,
  ];
  return { pieces: [...frame.pieces, ...shell.pieces], steps };
}
