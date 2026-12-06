// @ts-check
// Flat geometry in millimetres. A ring is a closed list of [x, y] points (the
// last point does not repeat the first). A region is a list of rings read with
// the even-odd rule, so holes need no special marking.

/** @typedef {number[]} Point @typedef {Point[]} Ring @typedef {{ x0: number, y0: number, x1: number, y1: number }} Rect */

const SIDE_MM = 1e-4; // how far off an edge the inside test looks
const SNAP_MM = 1e-3; // points closer than this are the same point

/** @param {Point} a @param {Point} b @param {number} t @returns {Point} */
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

/** Signed area, positive when the ring runs counter-clockwise (y up). @param {Ring} ring */
export function area(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  return sum / 2;
}

/** @param {Ring} ring */
export const perimeter = (ring) => ring.reduce((sum, p, i) => sum + Math.hypot(...sub(ring[(i + 1) % ring.length], p)), 0);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];

/** @param {Ring[]} rings @returns {Rect} */
export function bounds(rings) {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const ring of rings) for (const [x, y] of ring) {
    b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y);
    b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y);
  }
  return b;
}

/**
 * Where the line `point[axis] = c` crosses the rings, as sorted values of the
 * other coordinate. Half-open edges, so a vertex on the line counts once.
 * @param {Ring[]} rings @param {0 | 1} axis @param {number} c
 */
export function crossings(rings, axis, c) {
  const other = 1 - axis, hits = [];
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    if ((a[axis] <= c) !== (b[axis] <= c)) hits.push(a[other] + ((c - a[axis]) / (b[axis] - a[axis])) * (b[other] - a[other]));
  }
  return hits.sort((x, y) => x - y);
}

/** The stretches of the line `point[axis] = c` that lie inside the region. @param {Ring[]} rings @param {0 | 1} axis @param {number} c */
export function spans(rings, axis, c) {
  const hits = crossings(rings, axis, c), out = [];
  for (let i = 0; i + 1 < hits.length; i += 2) out.push([hits[i], hits[i + 1]]);
  return out;
}

/** @param {Ring[]} rings @param {Point} p */
export const inside = (rings, p) => crossings(rings, 1, p[1]).filter((x) => x < p[0]).length % 2 === 1;

/**
 * Join loose segments into rings, matching ends within SNAP_MM. A segment that
 * appears twice is used once. Chains that never close (a leaky mesh) are kept
 * if they have three points, closed by the ring's implicit last edge.
 * @param {Point[][]} segments
 */
export function chain(segments) {
  /** @type {Point[]} */ const points = [];
  const grid = new Map();
  const cell = (/** @type {Point} */ p) => [Math.floor(p[0] / SNAP_MM), Math.floor(p[1] / SNAP_MM)];
  const idOf = (/** @type {Point} */ p) => {
    const [cx, cy] = cell(p);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const k of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (Math.hypot(...sub(points[k], p)) <= SNAP_MM) return k;
    }
    points.push(p);
    const key = `${cx},${cy}`;
    grid.set(key, [...(grid.get(key) ?? []), points.length - 1]);
    return points.length - 1;
  };
  const edgeKey = (i, j) => (i < j ? `${i},${j}` : `${j},${i}`);
  const links = new Map(), known = new Set();
  for (const [a, b] of segments) {
    const i = idOf(a), j = idOf(b), key = edgeKey(i, j);
    if (i === j || known.has(key)) continue;
    known.add(key);
    links.set(i, [...(links.get(i) ?? []), j]);
    links.set(j, [...(links.get(j) ?? []), i]);
  }
  const used = new Set();
  const take = (i, j) => !used.has(edgeKey(i, j)) && Boolean(used.add(edgeKey(i, j)));
  const rings = [];
  for (const [start, nexts] of links) for (const first of nexts) {
    if (!take(start, first)) continue;
    const ring = [start];
    for (let at = first; at !== start && at !== undefined; at = links.get(at).find((/** @type {number} */ n) => take(at, n))) ring.push(at);
    if (ring.length >= 3) rings.push(ring.map((k) => points[k]));
  }
  return rings;
}

/** Drop points that sit on the line between their neighbours. @param {Ring} ring */
export function simplify(ring, tol = 0.01) {
  let pts = ring, changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    const out = [];
    pts.forEach((p, i) => {
      const prev = out.length ? out[out.length - 1] : pts[pts.length - 1], next = pts[(i + 1) % pts.length];
      const [dx, dy] = sub(next, prev), len = Math.hypot(dx, dy);
      const off = len ? Math.abs(dx * (p[1] - prev[1]) - dy * (p[0] - prev[0])) / len : Math.hypot(...sub(p, prev));
      if (off < tol) changed = true; else out.push(p);
    });
    pts = out;
  }
  return pts;
}

/** Positions (0..1 along ab) where cd crosses or overlaps ab. */
function cutParams(a, b, c, d) {
  const [rx, ry] = sub(b, a), [sx, sy] = sub(d, c), [qx, qy] = sub(c, a);
  const rr = rx * rx + ry * ry, den = rx * sy - ry * sx;
  if (Math.abs(den) <= 1e-12 * Math.sqrt(rr * (sx * sx + sy * sy))) {
    if (Math.abs(qx * ry - qy * rx) > 1e-6 * Math.sqrt(rr)) return [];
    return [(qx * rx + qy * ry) / rr, ((d[0] - a[0]) * rx + (d[1] - a[1]) * ry) / rr].filter((t) => t > 0 && t < 1);
  }
  const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
  return t > 0 && t < 1 && u >= -1e-9 && u <= 1 + 1e-9 ? [t] : [];
}

/**
 * Outline of a region built from several shapes (each a list of rings), as
 * rings. Every edge is split where other shapes cross it and kept when exactly
 * one of its two sides is inside. With "inside any shape" this is a union,
 * with "inside A and not inside B" a difference. `selfCross` also splits
 * edges where a shape crosses itself.
 * @param {Ring[][]} shapes @param {(p: Point) => boolean} isInside @param {boolean} [selfCross]
 */
export function outline(shapes, isInside, selfCross = false) {
  const edges = shapes.map((rings) => rings.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]])));
  const boxes = edges.map((list) => list.map(([a, b]) => bounds([[a, b]])));
  const kept = [];
  edges.forEach((own, s) => own.forEach(([a, b], e) => {
    const box = boxes[s][e], cuts = [0, 1];
    edges.forEach((list, t) => {
      if (t !== s || selfCross) list.forEach(([c, d], f) => {
        if (t === s && f === e) return;
        const o = boxes[t][f];
        if (o.x0 <= box.x1 && o.x1 >= box.x0 && o.y0 <= box.y1 && o.y1 >= box.y0) cuts.push(...cutParams(a, b, c, d));
      });
    });
    cuts.sort((x, y) => x - y);
    for (let k = 1; k < cuts.length; k++) {
      if (cuts[k] - cuts[k - 1] < 1e-9) continue;
      const p = lerp(a, b, cuts[k - 1]), q = lerp(a, b, cuts[k]), m = lerp(p, q, 0.5);
      const [dx, dy] = sub(q, p), len = Math.hypot(dx, dy), nx = (-dy / len) * SIDE_MM, ny = (dx / len) * SIDE_MM;
      if (isInside([m[0] + nx, m[1] + ny]) !== isInside([m[0] - nx, m[1] - ny])) kept.push([p, q]);
    }
  }));
  return chain(kept);
}

/** How many times the rings wind around p, counter-clockwise positive. @param {Ring[]} rings @param {Point} p */
function winding(rings, p) {
  let w = 0;
  for (const ring of rings) ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], side = (b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1]);
    if (a[1] <= p[1] && b[1] > p[1] && side > 0) w++;
    else if (a[1] > p[1] && b[1] <= p[1] && side < 0) w--;
  });
  return w;
}

/**
 * A region shrunk by `d` on every side (holes grow), as regions. Each edge
 * moves `d` inward, reflex corners get round joins, and only what the moved
 * rings still wind around counts: corners that fold over cancel out, and
 * parts thinner than 2d vanish. @param {Ring[]} region outer ring CCW, holes CW @param {number} d
 * @returns {Ring[][]}
 */
export function shrink(region, d) {
  const moved = region.map((ring) => ring.flatMap((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length], next = ring[(i + 1) % ring.length];
    const n1 = leftNormal(prev, p), n2 = leftNormal(p, next);
    const a1 = Math.atan2(n1[1], n1[0]), turn = Math.atan2(n1[0] * n2[1] - n1[1] * n2[0], n1[0] * n2[0] + n1[1] * n2[1]);
    // A right turn opens a gap on the inner side: bridge it with an arc around the corner.
    const steps = turn < 0 ? Math.ceil(-turn / (Math.PI / 12)) : 1;
    return Array.from({ length: steps + 1 }, (_, k) => {
      const a = turn < 0 ? a1 + (turn * k) / steps : k ? Math.atan2(n2[1], n2[0]) : a1;
      return [p[0] + d * Math.cos(a), p[1] + d * Math.sin(a)];
    });
  }));
  return regions(outline([moved], (pt) => winding(moved, pt) > 0, true).map((r) => simplify(r)).filter((r) => r.length >= 3), 0);
}

/** @param {Point} a @param {Point} b */
const leftNormal = (a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
  return [-dy / l, dx / l];
};

/** Make a ring run counter-clockwise (sign 1) or clockwise (sign -1). @param {Ring} ring @param {1 | -1} sign */
const orient = (ring, sign) => (Math.sign(area(ring)) === sign ? ring : [...ring].reverse());

/**
 * Group rings into regions, each `[outer, ...holes]` with the outer ring
 * counter-clockwise and holes clockwise. Regions thinner than `minWidth`
 * (twice the area over the perimeter) are dropped: a pen cannot draw them.
 * @param {Ring[]} rings @param {number} minWidth @returns {Ring[][]}
 */
export function regions(rings, minWidth) {
  const items = rings.map((ring) => ({ ring, size: Math.abs(area(ring)) })).filter((it) => it.size > 1e-6);
  const depth = (it) => items.filter((o) => o.size > it.size && inside([o.ring], it.ring[0])).length;
  const outers = [], holes = [];
  for (const it of items) (depth(it) % 2 ? holes : outers).push(it);
  const found = outers.map((o) => ({ size: o.size, rings: [orient(o.ring, 1)] }));
  for (const h of holes) {
    const parent = found.filter((o) => inside([o.rings[0]], h.ring[0])).sort((a, b) => a.size - b.size)[0];
    parent?.rings.push(orient(h.ring, -1));
  }
  return found
    .filter(({ rings: r }) => (2 * r.reduce((s, ring) => s + area(ring), 0)) / r.reduce((s, ring) => s + perimeter(ring), 0) >= minWidth)
    .sort((a, b) => b.size - a.size)
    .map((o) => o.rings);
}

/** The part of segment ab inside rect, as [t0, t1] along it, or null. @param {Point} a @param {Point} b @param {Rect} rect */
export function clipSegment(a, b, rect) {
  let t0 = 0, t1 = 1;
  const [dx, dy] = sub(b, a);
  for (const [p, q] of [[-dx, a[0] - rect.x0], [dx, rect.x1 - a[0]], [-dy, a[1] - rect.y0], [dy, rect.y1 - a[1]]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; t0 = Math.max(t0, r); }
    else { if (r < t0) return null; t1 = Math.min(t1, r); }
  }
  return t1 > t0 ? [t0, t1] : null;
}

/**
 * The stretches of a ring's outline inside rect, as open polylines. A ring
 * wholly inside comes back as one polyline that ends on its first point.
 * @param {Ring} ring @param {Rect} rect @returns {Point[][]}
 */
export function clipOutline(ring, rect) {
  const runs = [];
  let run = null, wraps = false;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], t = clipSegment(a, b, rect);
    if (!t) { run = null; return; }
    if (run && t[0] === 0) run.push(lerp(a, b, t[1]));
    else runs.push(run = [lerp(a, b, t[0]), lerp(a, b, t[1])]);
    if (i === 0) wraps = t[0] === 0;
    if (t[1] < 1) run = null;
  });
  // The first point is inside and the last run reaches it: one stretch, not two.
  if (run && wraps && runs.length > 1) runs[0] = [...runs.pop(), ...runs[0].slice(1)];
  return runs;
}

/** A ring cut down to rect (Sutherland-Hodgman); good for filling. @param {Ring} ring @param {Rect} rect */
export function clipRing(ring, rect) {
  let pts = ring;
  for (const [axis, at, sign] of [[0, rect.x0, 1], [0, rect.x1, -1], [1, rect.y0, 1], [1, rect.y1, -1]]) {
    const keep = (/** @type {Point} */ p) => (p[axis] - at) * sign >= 0;
    const out = [];
    pts.forEach((p, i) => {
      const prev = pts[(i + pts.length - 1) % pts.length];
      if (keep(p) !== keep(prev)) out.push(lerp(prev, p, (at - prev[axis]) / (p[axis] - prev[axis])));
      if (keep(p)) out.push(p);
    });
    pts = out;
  }
  return pts;
}
