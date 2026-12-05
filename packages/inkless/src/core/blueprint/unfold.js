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
  const [areaW, areaH0] = labelArea(s.label), areaH = s.label === "roll" ? ROLL_NET_MM : areaH0;
  const surface = remesh(solids, GRID_CELLS);
  const { verts, faces } = simplify(surface, s.faces || autoFaces(surface, areaW * areaH));
  const F = faces.length, normal = faces.map((f) => cross(sub(verts[f[1]], verts[f[0]]), sub(verts[f[2]], verts[f[0]])));
  const edgeKey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  /** @type {Map<string, { f: number, e: number }[]>} the faces on each edge; edge e of face f runs from f[e] to f[e + 1] */
  const sides = new Map();
  faces.forEach((f, fi) => f.forEach((v, e) => {
    const key = edgeKey(v, f[(e + 1) % 3]);
    sides.set(key, [...(sides.get(key) ?? []), { f: fi, e }]);
  }));
  const edgeLength = (f, e) => len(sub(verts[faces[f][(e + 1) % 3]], verts[faces[f][e]]));

  // Grow nets. flat[f] is face f laid flat, its corners in the face's own order.
  const net = new Int32Array(F).fill(-1), flat = /** @type {Point[][]} */ ([]), joined = new Set();
  const nets = /** @type {number[][]} */ ([]);
  const order = [...faces.keys()].sort((a, b) => len(normal[b]) - len(normal[a]));
  for (const seed of order) {
    if (net[seed] >= 0) continue;
    const id = nets.length, members = [seed];
    nets.push(members);
    net[seed] = id;
    const [a, b, c] = faces[seed].map((v) => verts[v]), ab = sub(b, a), l = len(ab), x = dot(sub(c, a), ab) / l;
    flat[seed] = [[0, 0], [l, 0], [x, len(sub(sub(c, a), ab.map((v) => (v * x) / l)))]];
    // Extents of the net turned to each angle, to know whether it still fits a label.
    const extents = ANGLES.map(() => [Infinity, -Infinity, Infinity, -Infinity]);
    const grow = (ext, pts) => ANGLES.map((t, i) => {
      const e = [...ext[i]], cos = Math.cos(t), sin = Math.sin(t);
      for (const [px, py] of pts) {
        const u = px * cos - py * sin, w = px * sin + py * cos;
        e[0] = Math.min(e[0], u); e[1] = Math.max(e[1], u); e[2] = Math.min(e[2], w); e[3] = Math.max(e[3], w);
      }
      return e;
    });
    let ext = grow(extents, flat[seed]);
    const fits = (e) => e.some(([u0, u1, w0, w1]) => u1 - u0 <= areaW && w1 - w0 <= areaH);
    const open = [0, 1, 2].map((e) => ({ f: seed, e }));
    while (open.length) {
      // Fold across the longest edge first, so the edges left to weld are short.
      open.sort((p, q) => edgeLength(p.f, p.e) - edgeLength(q.f, q.e));
      const { f, e } = /** @type {{ f: number, e: number }} */ (open.pop());
      const across = sides.get(edgeKey(faces[f][e], faces[f][(e + 1) % 3]));
      if (across.length !== 2) continue;
      const { f: g, e: ge } = across[0].f === f ? across[1] : across[0];
      if (net[g] >= 0) continue;
      // Turn g about the shared edge into the plane of the net, on the far side from f.
      const pa = flat[f][e], pb = flat[f][(e + 1) % 3], A = verts[faces[f][e]], B = verts[faces[f][(e + 1) % 3]];
      const third = (ge + 2) % 3, R = verts[faces[g][third]], AB = sub(B, A), l2 = dot(AB, AB);
      const t = dot(sub(R, A), AB) / l2, h = len(sub(sub(R, A), AB.map((v) => v * t)));
      const d = [pb[0] - pa[0], pb[1] - pa[1]], dl = Math.hypot(d[0], d[1]);
      const pr = [pa[0] + d[0] * t + (d[1] / dl) * h, pa[1] + d[1] * t - (d[0] / dl) * h];
      const tri = [];
      tri[ge] = pb; tri[(ge + 1) % 3] = pa; tri[third] = pr;
      const next = grow(ext, [pr]);
      if (!fits(next) || members.some((m) => overlaps(flat[m], tri))) continue;
      flat[g] = tri;
      net[g] = id;
      members.push(g);
      joined.add(edgeKey(faces[f][e], faces[f][(e + 1) % 3]));
      ext = next;
      open.push({ f: g, e: (ge + 1) % 3 }, { f: g, e: third });
    }
    // Turn the net to the angle where its box is smallest and still fits.
    const best = ANGLES.map((angle, i) => ({ angle, e: ext[i] }))
      .sort((p, q) => Number(fits([q.e])) - Number(fits([p.e])) || (p.e[1] - p.e[0]) * (p.e[3] - p.e[2]) - (q.e[1] - q.e[0]) * (q.e[3] - q.e[2]))[0];
    const cos = Math.cos(best.angle), sin = Math.sin(best.angle);
    for (const m of members) flat[m] = flat[m].map(([px, py]) => [px * cos - py * sin, px * sin + py * cos]);
  }

  // Cut edges: pair the sides of every edge not folded inside a net.
  const cuts = /** @type {{ key: string, a: { f: number, e: number }, b: { f: number, e: number } }[]} */ ([]);
  for (const [key, list2] of sides) if (!joined.has(key)) for (let i = 0; i + 1 < list2.length; i += 2) cuts.push({ key, a: list2[i], b: list2[i + 1] });

  // Build order: start with the biggest net, then always the net sharing most edges with those placed.
  const placed = [], left = new Set(nets.keys());
  while (left.size) {
    const shared = (n) => cuts.filter((c) => (net[c.a.f] === n && placed.includes(net[c.b.f])) || (net[c.b.f] === n && placed.includes(net[c.a.f]))).length;
    const pick = [...left].sort((p, q) => shared(q) - shared(p) || nets[q].length - nets[p].length)[0];
    placed.push(pick);
    left.delete(pick);
  }
  const rank = new Int32Array(nets.length);
  placed.forEach((n, i) => { rank[n] = i; });
  // Number the edges in build order, so the numbers count up as the model closes.
  const late = (c) => Math.max(rank[net[c.a.f]], rank[net[c.b.f]]);
  cuts.sort((p, q) => late(p) - late(q) || Math.min(rank[net[p.a.f]], rank[net[p.b.f]]) - Math.min(rank[net[q.a.f]], rank[net[q.b.f]]));
  const numberOf = new Map();
  cuts.forEach((c, i) => { numberOf.set(`${c.a.f}:${c.a.e}`, i + 1); numberOf.set(`${c.b.f}:${c.b.e}`, i + 1); });

  const pieces = placed.map((n, i) => {
    const members = nets[n], id = `N${i + 1}`, folds = [], valleys = [], notes = [], boundary = [];
    for (const f of members) for (let e = 0; e < 3; e++) {
      const p = flat[f][e], q = flat[f][(e + 1) % 3], key = edgeKey(faces[f][e], faces[f][(e + 1) % 3]);
      if (joined.has(key)) {
        // Each fold once: from the face that has it running forwards in the lower face number.
        const other = sides.get(key).find((side) => side.f !== f);
        if (!other || other.f < f) continue;
        const nf = normal[f], ng = normal[other.f];
        if (dot(nf, ng) >= FLAT * len(nf) * len(ng)) continue;
        folds.push([p, q]);
        valleys.push(dot(sub(verts[faces[other.f][(other.e + 2) % 3]], verts[faces[f][e]]), nf) > 0);
        continue;
      }
      boundary.push([p, q]);
      const number = numberOf.get(`${f}:${e}`);
      if (!number) continue;
      // The number sits just inside the face, off the middle of its edge.
      const r = flat[f][(e + 2) % 3], dx = q[0] - p[0], dy = q[1] - p[1], dl = Math.hypot(dx, dy);
      const reach = Math.abs((r[0] - p[0]) * dy - (r[1] - p[1]) * dx) / dl, step = Math.min(1.8, reach * 0.3);
      notes.push({ text: String(number), at: [(p[0] + q[0]) / 2 - (dy / dl) * step, (p[1] + q[1]) / 2 + (dx / dl) * step] });
    }
    const surface = Float32Array.from(members.flatMap((f) => faces[f].flatMap((v) => verts[v])));
    const part = {
      id, name: `net ${i + 1}`, polygons: regions(chain(boundary), 0).flat(), slots: [],
      surface, faces: members.map((f) => flat[f]), folds, valleys, notes,
    };
    return { part, hint: `${members.length} face${members.length > 1 ? "s" : ""}`, cross: false };
  });

  // Steps: fold each net, weld its own edges, then join it to the nets before it.
  const steps = [{ text: "Fold along the thin lines with the traced side out: solid lines make a ridge, dashed lines a valley.", parts: [] }];
  /** Edge numbers as words, runs shortened: "1 to 4 and 7". */
  const numbers = (cs) => {
    const runs = [];
    for (const n of cs.map((c) => cuts.indexOf(c) + 1).sort((x, y) => x - y)) {
      const last = runs[runs.length - 1];
      if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
    }
    return list(runs.map(([x, y]) => (x === y ? String(x) : `${x} ${y > x + 1 ? "to" : "and"} ${y}`)));
  };
  placed.forEach((n, i) => {
    const id = `N${i + 1}`, own = cuts.filter((c) => net[c.a.f] === n && net[c.b.f] === n);
    const toEarlier = cuts.filter((c) => late(c) === i && !own.includes(c));
    const earlier = [...new Set(toEarlier.map((c) => (rank[net[c.a.f]] === i ? net[c.b.f] : net[c.a.f])))].map((m) => `N${rank[m] + 1}`);
    const parts = [id, ...earlier], plural = (cs) => (cs.length > 1 ? "edges" : "edge");
    const close = own.length ? `close ${id} with ${plural(own)} ${numbers(own)}` : "";
    if (i === 0) steps.push({ text: own.length ? `Fold ${id} and weld ${plural(own)} ${numbers(own)} to the same numbers on it.` : `Fold ${id}.`, parts });
    else if (!toEarlier.length) steps.push({ text: `${id} is a separate part: fold it${close ? `, ${close},` : ""} and set it where the 3D view shows.`, parts });
    else steps.push({ text: `Join ${id} to ${list(earlier)}: weld ${plural(toEarlier)} ${numbers(toEarlier)} to the same numbers${close ? `, then ${close}` : ""}.`, parts });
  });
  return { pieces, steps };
}
