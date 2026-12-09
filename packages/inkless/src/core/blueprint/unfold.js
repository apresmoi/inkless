// @ts-check
// Unfold: papercraft nets. The model is rebuilt as one simple closed surface
// (remesh.js), then its faces are unfolded flat a face at a time, each net
// growing across its longest edges while it stays free of overlaps and fits
// on one label. Every edge cut open gets a number on both sides: the pen
// welds edges with the same number together.
import { chain, regions } from "./geometry.js";
import { labelArea } from "./layout.js";
import { list } from "./methods.js";
import { remesh, simplify } from "./remesh.js";

/** @typedef {import("./methods.js").Input} Input @typedef {import("./methods.js").MethodResult} MethodResult @typedef {import("./geometry.js").Point} Point */

const GRID_CELLS = 48; // samples along the largest side before simplifying
const ROLL_NET_MM = 100; // nets on the roll stay this short
const FACE_SHARE = 0.12, AUTO_MIN = 60, AUTO_MAX = 300; // automatic face count: each face about this share of a label
const ANGLES = Array.from({ length: 36 }, (_, i) => (i * Math.PI) / 36);
const COS = ANGLES.map(Math.cos), SIN = ANGLES.map(Math.sin);
const FLAT = Math.cos((2 * Math.PI) / 180); // folds flatter than 2 degrees are not drawn

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(...a);

/** Do two flat triangles overlap by more than a hair? Separating axes. @param {Point[]} a @param {Point[]} b */
function overlaps(a, b) {
  for (const tri of [a, b]) for (let i = 0; i < 3; i++) {
    const p = tri[i], q = tri[(i + 1) % 3], nx = q[1] - p[1], ny = p[0] - q[0], l = Math.hypot(nx, ny);
    const proj = (t) => t.map(([x, y]) => (x * nx + y * ny) / l);
    const pa = proj(a), pb = proj(b);
    if (Math.max(...pa) <= Math.min(...pb) + 1e-3 || Math.max(...pb) <= Math.min(...pa) + 1e-3) return false;
  }
  return true;
}

/** Enough faces that a few fit on one label, so big models get more, smaller faces. @param {import("./remesh.js").Indexed} mesh */
function autoFaces({ verts, faces }, labelMm2) {
  const total = faces.reduce((sum, [a, b, c]) => sum + len(cross(sub(verts[b], verts[a]), sub(verts[c], verts[a]))) / 2, 0);
  return Math.min(AUTO_MAX, Math.max(AUTO_MIN, Math.round(total / (labelMm2 * FACE_SHARE))));
}

/** @param {Input} input @returns {MethodResult} */
export function unfold({ solids, s }) {
  const [areaW, areaH0] = labelArea(s.label, s.marginMm), areaH = s.label === "roll" ? ROLL_NET_MM : areaH0;
  const surface = remesh(solids, GRID_CELLS);
  return nets(simplify(surface, s.faces || autoFaces(surface, areaW * areaH)), { areaW, areaH });
}

/** A max-heap of face edges by length, newest first among equals. */
function edgeQueue() {
  const heap = /** @type {{ f: number, e: number, l: number, n: number }[]} */ ([]);
  let added = 0;
  const above = (a, b) => heap[a].l > heap[b].l || (heap[a].l === heap[b].l && heap[a].n > heap[b].n);
  const swap = (a, b) => { [heap[a], heap[b]] = [heap[b], heap[a]]; };
  return {
    size: () => heap.length,
    push(f, e, l) {
      heap.push({ f, e, l, n: added++ });
      for (let i = heap.length - 1; i > 0 && above(i, (i - 1) >> 1); i = (i - 1) >> 1) swap(i, (i - 1) >> 1);
    },
    pop() {
      const top = heap[0], last = /** @type {typeof top} */ (heap.pop());
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          const l = 2 * i + 1, r = l + 1;
          let m = i;
          if (l < heap.length && above(l, m)) m = l;
          if (r < heap.length && above(r, m)) m = r;
          if (m === i) break;
          swap(i, m);
          i = m;
        }
      }
      return top;
    },
  };
}

/**
 * @typedef {object} NetOptions
 * @property {number} areaW  a net stays within this box (turned to fit), or Infinity: big nets are tiled across labels
 * @property {number} areaH
 * @property {(n1: number[], n2: number[]) => boolean} [foldable]  may the net grow across the edge between faces with these normals
 * @property {"net" | "panel"} [kind]  nets fold along drawn lines, each cut edge numbered; panels are flat faces
 *   (curved strips bend) and every seam between two panels gets one number
 * @property {(groups: { index: number, members: number[], polygons: Point[][], curved: boolean }[], mesh: { verts: number[][], faces: number[][], normal: number[][] }) => Set<number>} [keep]
 *   optional subset of unfolded groups to emit (e.g. dropping thin edge strips and paired back faces)
 * @property {boolean} [framed]  whether panels wrap an inner slotted frame (default true)
 */

/**
 * Lay a closed surface flat in pieces, growing each across its longest edges
 * while it stays free of overlaps and fits. @param {import("./remesh.js").Indexed} mesh @param {NetOptions} o
 * @returns {MethodResult}
 */
export function nets({ verts, faces }, { areaW, areaH, foldable = () => true, kind = "net", keep, framed = true }) {
  const panel = kind === "panel", letter = panel ? "P" : "N";
  const F = faces.length, normal = faces.map((f) => cross(sub(verts[f[1]], verts[f[0]]), sub(verts[f[2]], verts[f[0]])));
  const edgeKey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  /** @type {Map<string, { f: number, e: number }[]>} the faces on each edge; edge e of face f runs from f[e] to f[e + 1] */
  const sides = new Map();
  faces.forEach((f, fi) => f.forEach((v, e) => {
    const key = edgeKey(v, f[(e + 1) % 3]);
    sides.set(key, [...(sides.get(key) ?? []), { f: fi, e }]);
  }));
  const edgeLength = (f, e) => len(sub(verts[faces[f][(e + 1) % 3]], verts[faces[f][e]]));
  const cell = (2 * faces.reduce((sum, _, f) => sum + edgeLength(f, 0) + edgeLength(f, 1) + edgeLength(f, 2), 0)) / (3 * faces.length || 1) || 1;

  // Grow nets. flat[f] is face f laid flat, its corners in the face's own order.
  const net = new Int32Array(F).fill(-1), flat = /** @type {Point[][]} */ ([]), joined = new Set();
  const groups = /** @type {number[][]} */ ([]);
  const order = [...faces.keys()].sort((a, b) => len(normal[b]) - len(normal[a]));
  const bounded = Number.isFinite(areaW) && Number.isFinite(areaH);
  for (const seed of order) {
    if (net[seed] >= 0) continue;
    const id = groups.length, members = [seed];
    groups.push(members);
    net[seed] = id;
    const [a, b, c] = faces[seed].map((v) => verts[v]), ab = sub(b, a), l = len(ab), x = dot(sub(c, a), ab) / l;
    flat[seed] = [[0, 0], [l, 0], [x, len(sub(sub(c, a), ab.map((v) => (v * x) / l)))]];
    // Faces laid so far, bucketed by grid cell, so a new face is only checked against its neighbours.
    const cells = new Map();
    const cellsOf = (tri, visit) => {
      const xs = tri.map((p) => Math.floor(p[0] / cell)), ys = tri.map((p) => Math.floor(p[1] / cell));
      for (let i = Math.min(...xs); i <= Math.max(...xs); i++) for (let j = Math.min(...ys); j <= Math.max(...ys); j++) visit(`${i},${j}`);
    };
    const place = (f) => cellsOf(flat[f], (k) => { const list = cells.get(k); if (list) list.push(f); else cells.set(k, [f]); });
    const clashes = (tri) => {
      const seen = new Set();
      let hit = false;
      cellsOf(tri, (k) => {
        if (!hit) for (const m of cells.get(k) ?? []) if (!seen.has(m)) { seen.add(m); if (overlaps(flat[m], tri)) { hit = true; break; } }
      });
      return hit;
    };
    place(seed);
    // Extents of the net turned to each angle, to know whether it still fits a label.
    const extents = ANGLES.map(() => [Infinity, -Infinity, Infinity, -Infinity]);
    const grow = (ext, pts) => ANGLES.map((_, i) => {
      const e = [...ext[i]], cos = COS[i], sin = SIN[i];
      for (const [px, py] of pts) {
        const u = px * cos - py * sin, w = px * sin + py * cos;
        e[0] = Math.min(e[0], u); e[1] = Math.max(e[1], u); e[2] = Math.min(e[2], w); e[3] = Math.max(e[3], w);
      }
      return e;
    });
    let ext = grow(extents, flat[seed]);
    const fits = (e) => !bounded || e.some(([u0, u1, w0, w1]) => u1 - u0 <= areaW && w1 - w0 <= areaH);
    // Fold across the longest edge first, so the edges left to weld are short; ties go to the newest edge.
    const open = edgeQueue();
    for (let e = 0; e < 3; e++) open.push(seed, e, edgeLength(seed, e));
    while (open.size()) {
      const { f, e } = open.pop();
      const across = sides.get(edgeKey(faces[f][e], faces[f][(e + 1) % 3]));
      if (across.length !== 2) continue;
      const { f: g, e: ge } = across[0].f === f ? across[1] : across[0];
      if (net[g] >= 0 || !foldable(normal[f], normal[g])) continue;
      // Turn g about the shared edge into the plane of the net, on the far side from f.
      const pa = flat[f][e], pb = flat[f][(e + 1) % 3], A = verts[faces[f][e]], B = verts[faces[f][(e + 1) % 3]];
      const third = (ge + 2) % 3, R = verts[faces[g][third]], AB = sub(B, A), l2 = dot(AB, AB);
      const t = dot(sub(R, A), AB) / l2, h = len(sub(sub(R, A), AB.map((v) => v * t)));
      const d = [pb[0] - pa[0], pb[1] - pa[1]], dl = Math.hypot(d[0], d[1]);
      const pr = [pa[0] + d[0] * t + (d[1] / dl) * h, pa[1] + d[1] * t - (d[0] / dl) * h];
      const tri = [];
      tri[ge] = pb; tri[(ge + 1) % 3] = pa; tri[third] = pr;
      const next = bounded ? grow(ext, [pr]) : ext; // unbounded pieces need no size check
      if (!fits(next) || clashes(tri)) continue;
      flat[g] = tri;
      place(g);
      net[g] = id;
      members.push(g);
      joined.add(edgeKey(faces[f][e], faces[f][(e + 1) % 3]));
      ext = next;
      open.push(g, (ge + 1) % 3, edgeLength(g, (ge + 1) % 3));
      open.push(g, third, edgeLength(g, third));
    }
    // Turn the net to the angle where its box is smallest and still fits, including exact boundary edge angles so flat rectangles never skew.
    if (!bounded) ext = grow(extents, members.flatMap((m) => flat[m])); // unbounded nets skipped the running extents
    const candidates = ANGLES.map((angle, i) => ({ angle, e: ext[i] }));
    if (panel) {
      // The longest outline edges' own angles (a few are enough: a curved strip has hundreds).
      const seen = new Set(), pts = members.flatMap((m) => flat[m]), edges = [];
      for (const m of members) for (let e = 0; e < 3; e++) {
        if (!joined.has(edgeKey(faces[m][e], faces[m][(e + 1) % 3]))) edges.push([flat[m][e], flat[m][(e + 1) % 3]]);
      }
      edges.sort(([p1, q1], [p2, q2]) => Math.hypot(q2[0] - p2[0], q2[1] - p2[1]) - Math.hypot(q1[0] - p1[0], q1[1] - p1[1]));
      for (const [p, q] of edges) {
        if (seen.size >= 8) break;
        const a = ((-Math.atan2(q[1] - p[1], q[0] - p[0])) % (Math.PI / 2) + Math.PI / 2) % (Math.PI / 2);
        const bucket = Math.round(a * 1000);
        if (seen.has(bucket)) continue;
        seen.add(bucket);
        const cos = Math.cos(a), sin = Math.sin(a), box = [Infinity, -Infinity, Infinity, -Infinity];
        for (const [px, py] of pts) {
          const u = px * cos - py * sin, w = px * sin + py * cos;
          box[0] = Math.min(box[0], u); box[1] = Math.max(box[1], u); box[2] = Math.min(box[2], w); box[3] = Math.max(box[3], w);
        }
        candidates.push({ angle: a, e: box });
      }
    }
    const best = candidates
      .sort((p, q) => Number(fits([q.e])) - Number(fits([p.e])) || (p.e[1] - p.e[0]) * (p.e[3] - p.e[2]) - (q.e[1] - q.e[0]) * (q.e[3] - q.e[2]))[0];
    const cos = Math.cos(best.angle), sin = Math.sin(best.angle);
    for (const m of members) flat[m] = flat[m].map(([px, py]) => [px * cos - py * sin, px * sin + py * cos]);
  }

  // An edge whose two faces landed side by side in the same piece (a ring of
  // faces closing around a hole) is no cut.
  const same = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
  for (const [key, [s1, s2, ...more]] of sides) {
    if (more.length || !s2 || joined.has(key) || net[s1.f] !== net[s2.f]) continue;
    const a1 = flat[s1.f][s1.e], b1 = flat[s1.f][(s1.e + 1) % 3], a2 = flat[s2.f][s2.e], b2 = flat[s2.f][(s2.e + 1) % 3];
    if (same(a1, b2) && same(b1, a2)) joined.add(key);
  }

  // Precompute each group's 2D outline and curvature so callers can filter groups cleanly before numbering seams.
  const groupInfo = groups.map((members, index) => {
    const boundary = [];
    for (const f of members) for (let e = 0; e < 3; e++) {
      if (!joined.has(edgeKey(faces[f][e], faces[f][(e + 1) % 3]))) boundary.push([flat[f][e], flat[f][(e + 1) % 3]]);
    }
    const polygons = regions(chain(boundary), 0).flat();
    const curved = panel && members.some((f) => dot(normal[f], normal[members[0]]) < FLAT * len(normal[f]) * len(normal[members[0]]));
    return { index, members, polygons, curved };
  });
  const kept = keep ? keep(groupInfo, { verts, faces, normal }) : new Set(groups.keys());

  // Cut edges: pair the sides of every edge not folded inside a net, keeping only seams between kept pieces.
  const cuts = /** @type {{ key: string, a: { f: number, e: number }, b: { f: number, e: number } }[]} */ ([]);
  for (const [key, list2] of sides) if (!joined.has(key)) for (let i = 0; i + 1 < list2.length; i += 2) {
    if (kept.has(net[list2[i].f]) && kept.has(net[list2[i + 1].f])) cuts.push({ key, a: list2[i], b: list2[i + 1] });
  }

  // Build order: start with the biggest piece, then always the piece sharing most edges with those placed.
  const groupArea = groups.map((members) => members.reduce((sum, f) => sum + len(normal[f]) / 2, 0));
  const placed = [], left = new Set(kept);
  while (left.size) {
    const shared = (n) => cuts.filter((c) => (net[c.a.f] === n && placed.includes(net[c.b.f])) || (net[c.b.f] === n && placed.includes(net[c.a.f]))).length;
    const pick = [...left].sort((p, q) => shared(q) - shared(p) || (panel ? groupArea[q] - groupArea[p] : groups[q].length - groups[p].length))[0];
    placed.push(pick);
    left.delete(pick);
  }
  const rank = new Int32Array(groups.length).fill(-1);
  placed.forEach((n, i) => { rank[n] = i; });
  // Number the edges in build order, so the numbers count up as the model closes.
  // Panels number each seam (all cut edges between the same two panels) once.
  const late = (c) => Math.max(rank[net[c.a.f]], rank[net[c.b.f]]);
  cuts.sort((p, q) => late(p) - late(q) || Math.min(rank[net[p.a.f]], rank[net[p.b.f]]) - Math.min(rank[net[q.a.f]], rank[net[q.b.f]]));
  const seamOf = (c) => (panel ? [net[c.a.f], net[c.b.f]].sort((x, y) => x - y).join("-") : c);
  const seamNumber = new Map();
  for (const c of cuts) if (!seamNumber.has(seamOf(c))) seamNumber.set(seamOf(c), seamNumber.size + 1);
  const number = (c) => seamNumber.get(seamOf(c));
  const numberOf = new Map();
  for (const c of cuts) { numberOf.set(`${c.a.f}:${c.a.e}`, number(c)); numberOf.set(`${c.b.f}:${c.b.e}`, number(c)); }

  const pieces = placed.map((n, i) => {
    const { members, polygons, curved } = groupInfo[n], id = `${letter}${i + 1}`, folds = [], valleys = [];
    /** @type {Map<number, { text: string, at: Point, length: number }>} panels: one note per seam, on its longest edge */
    const notes = new Map(), netNotes = [];
    for (const f of members) for (let e = 0; e < 3; e++) {
      const p = flat[f][e], q = flat[f][(e + 1) % 3], key = edgeKey(faces[f][e], faces[f][(e + 1) % 3]);
      if (joined.has(key)) {
        if (panel) continue; // a curved panel bends; it has no fold lines
        // Each fold once: from the face that has it running forwards in the lower face number.
        const other = sides.get(key).find((side) => side.f !== f);
        if (!other || other.f < f) continue;
        const nf = normal[f], ng = normal[other.f];
        if (dot(nf, ng) >= FLAT * len(nf) * len(ng)) continue;
        folds.push([p, q]);
        valleys.push(dot(sub(verts[faces[other.f][(other.e + 2) % 3]], verts[faces[f][e]]), nf) > 0);
        continue;
      }
      const seam = numberOf.get(`${f}:${e}`);
      if (!seam) continue;
      // The number sits just inside the face, off the middle of its edge.
      const r = flat[f][(e + 2) % 3], dx = q[0] - p[0], dy = q[1] - p[1], dl = Math.hypot(dx, dy);
      const reach = Math.abs((r[0] - p[0]) * dy - (r[1] - p[1]) * dx) / dl, step = Math.min(panel ? 3 : 1.8, reach * 0.3);
      const note = { text: String(seam), at: /** @type {Point} */ ([(p[0] + q[0]) / 2 - (dy / dl) * step, (p[1] + q[1]) / 2 + (dx / dl) * step]), length: dl };
      if (!panel) netNotes.push(note);
      else if ((notes.get(seam)?.length ?? 0) < dl) notes.set(seam, note);
    }
    const surface = Float32Array.from(members.flatMap((f) => faces[f].flatMap((v) => verts[v])));
    const part = {
      id, name: `${kind} ${i + 1}`, polygons, slots: [], surface,
      ...(panel ? {} : { faces: members.map((f) => flat[f]), folds, valleys }),
      notes: (panel ? [...notes.values()] : netNotes).map(({ text, at }) => ({ text, at })),
    };
    return { part, hint: panel ? (curved ? "curved: bend it" : "flat") : `${members.length} face${members.length > 1 ? "s" : ""}`, cross: false };
  });

  // Steps: fold each net, weld its own edges, then join it to the nets before it.
  const steps = panel ? [] : [{ text: "Fold along the thin lines with the traced side out: solid lines make a ridge, dashed lines a valley.", parts: [] }];
  /** Edge numbers as words, runs shortened: "1 to 4 and 7". */
  const numbers = (cs) => {
    const runs = [];
    for (const n of [...new Set(cs.map(number))].sort((x, y) => x - y)) {
      const last = runs[runs.length - 1];
      if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
    }
    return list(runs.map(([x, y]) => (x === y ? String(x) : `${x} ${y > x + 1 ? "to" : "and"} ${y}`)));
  };
  const fold = panel ? (id) => (pieces[Number(id.slice(1)) - 1].hint === "flat" ? "" : `bend ${id} to its curve`) : (id) => `fold ${id}`;
  placed.forEach((n, i) => {
    const id = `${letter}${i + 1}`, own = cuts.filter((c) => net[c.a.f] === n && net[c.b.f] === n);
    const toEarlier = cuts.filter((c) => late(c) === i && !own.includes(c));
    const earlier = [...new Set(toEarlier.map((c) => (rank[net[c.a.f]] === i ? net[c.b.f] : net[c.a.f])))].map((m) => `${letter}${rank[m] + 1}`);
    const parts = [id, ...earlier], plural = (cs) => (new Set(cs.map(number)).size > 1 ? "edges" : "edge");
    const close = own.length ? `close ${id} with ${plural(own)} ${numbers(own)}` : "";
    const shape = fold(id), Shape = shape && shape[0].toUpperCase() + shape.slice(1);
    if (i === 0 && panel) {
      const lead = [shape && Shape, own.length && `${shape ? "weld" : "Weld"} ${plural(own)} ${numbers(own)} to the same numbers on ${shape ? "it" : id}`].filter(Boolean).join(", ");
      steps.push({ text: framed
        ? `${lead}${lead ? ", then weld it" : `Weld ${id}`} onto the frame where the 3D view shows it.`
        : `${lead ? `${lead}, then start with ${id}` : `Start with ${id}`} as the base piece.`, parts });
    } else if (i === 0) {
      if (shape || own.length) steps.push({ text: own.length ? `${Shape || `Take ${id}`} and weld ${plural(own)} ${numbers(own)} to the same numbers on it.` : `${Shape}.`, parts });
    } else if (!toEarlier.length) steps.push({ text: `${id} is a separate part: ${shape ? `${shape}${close ? `, ${close},` : ""} and set it` : close ? `${close} and set it` : "set it"} where the 3D view shows.`, parts });
    else steps.push({ text: `Join ${id} to ${list(earlier)}${panel && shape ? ` (${shape} first)` : ""}: weld ${plural(toEarlier)} ${numbers(toEarlier)} to the same numbers${close ? `, then ${close}` : ""}.`, parts });
  });
  return { pieces, steps };
}
