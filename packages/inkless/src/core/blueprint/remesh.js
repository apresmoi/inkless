// @ts-check
// A clean, simple surface for unfolding. Any model (several overlapping
// solids, small leaks) is sampled on a grid, the outside of the union is
// rebuilt as one closed surface (surface nets), and that surface is reduced
// to a few faces by edge collapses ranked by quadric error (Garland and
// Heckbert 1997).

/** @typedef {ReturnType<typeof import("./mesh.js").shells>} Shells @typedef {{ verts: number[][], faces: number[][] }} Indexed */

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
// Weight that also makes short edges go first, so faces end up of similar size.
const SHORT = 0.05;

/**
 * Rays along `axis` through every grid line: where they run inside the union
 * of the shells, as sorted [in, out] stretches per ray.
 * @param {Shells} solids @param {number} axis @param {number[]} n nodes per axis @param {(a: number, i: number) => number} node
 */
function rays(solids, axis, n, node) {
  const b = (axis + 1) % 3, c = (axis + 2) % 3, h = node(0, 1) - node(0, 0);
  const out = Array.from({ length: n[b] * n[c] }, () => /** @type {number[][]} */ ([]));
  for (const { positions: p } of solids) {
    const hits = new Map();
    for (let t = 0; t < p.length; t += 9) {
      const v = [0, 3, 6].map((o) => [p[t + o + b], p[t + o + c], p[t + o + axis]]);
      const d = (v[1][0] - v[0][0]) * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * (v[1][1] - v[0][1]);
      if (Math.abs(d) < 1e-12) continue;
      const lo = (k) => Math.max(0, Math.ceil((Math.min(v[0][k], v[1][k], v[2][k]) - node(k ? c : b, 0)) / h));
      const hi = (k) => Math.min(n[k ? c : b] - 1, Math.floor((Math.max(v[0][k], v[1][k], v[2][k]) - node(k ? c : b, 0)) / h));
      for (let j = lo(0); j <= hi(0); j++) for (let k = lo(1); k <= hi(1); k++) {
        const x = node(b, j) - v[0][0], y = node(c, k) - v[0][1];
        const w1 = (x * (v[2][1] - v[0][1]) - (v[2][0] - v[0][0]) * y) / d, w2 = ((v[1][0] - v[0][0]) * y - x * (v[1][1] - v[0][1])) / d;
        if (w1 < 0 || w2 < 0 || w1 + w2 > 1) continue;
        const ray = j * n[c] + k, list = hits.get(ray);
        const at = v[0][2] + w1 * (v[1][2] - v[0][2]) + w2 * (v[2][2] - v[0][2]);
        if (list) list.push(at); else hits.set(ray, [at]);
      }
    }
    for (const [ray, list] of hits) {
      list.sort((x, y) => x - y);
      for (let i = 0; i + 1 < list.length; i += 2) out[ray].push([list[i], list[i + 1]]);
    }
  }
  // The union: merge overlapping stretches from different shells.
  return out.map((list) => list.sort((x, y) => x[0] - y[0]).reduce((acc, [s, e]) => {
    const last = acc[acc.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else acc.push([s, e]);
    return acc;
  }, /** @type {number[][]} */ ([])));
}

/**
 * One closed surface around the union of the shells, sampled with `cells`
 * grid cells along the largest side. Faces run counter-clockwise seen from outside.
 * @param {Shells} solids @param {number} cells @returns {Indexed}
 */
export function remesh(solids, cells) {
  const lo = [0, 1, 2].map((a) => Math.min(...solids.map((s) => s.min[a]))), hi = [0, 1, 2].map((a) => Math.max(...solids.map((s) => s.max[a])));
  const h = Math.max(...hi.map((v, a) => v - lo[a])) / cells;
  const n = [0, 1, 2].map((a) => Math.ceil((hi[a] - lo[a]) / h) + 3);
  // Small odd offsets keep the rays off mesh edges and vertices.
  const start = [0, 1, 2].map((a) => (lo[a] + hi[a]) / 2 - ((n[a] - 1) * h) / 2 + h * [0.0137, 0.0219, 0.0071][a]);
  const node = (a, i) => start[a] + i * h;
  const along = [0, 1, 2].map((a) => rays(solids, a, n, node));
  const at = (i, j, k) => i + n[0] * (j + n[1] * k);
  const inside = new Uint8Array(n[0] * n[1] * n[2]);
  along[2].forEach((list, ray) => {
    const i = Math.floor(ray / n[1]), j = ray % n[1];
    for (const [s, e] of list) for (let k = Math.max(0, Math.ceil((s - start[2]) / h)); k < n[2] && node(2, k) <= e; k++) inside[at(i, j, k)] = 1;
  });

  const m = n.map((x) => x - 1), cell = (idx) => idx[0] + m[0] * (idx[1] + m[1] * idx[2]);
  const sum = new Float64Array(m[0] * m[1] * m[2] * 3), hits = new Uint16Array(m[0] * m[1] * m[2]);
  /** @type {{ a: number, idx: number[], out: boolean }[]} */ const edges = [];
  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) {
      const idx = [i, j, k];
      if (idx[a] + 1 >= n[a]) continue;
      const next = [...idx];
      next[a]++;
      const p = inside[at(i, j, k)];
      if (p === inside[at(next[0], next[1], next[2])]) continue;
      // Where the surface crosses this grid edge: the ray along it says exactly, or take the middle.
      const t0 = node(a, idx[a]), t1 = t0 + h;
      const ends = along[a][idx[b] * n[c] + idx[c]].flat().filter((t) => t >= t0 && t <= t1);
      const point = [node(0, i), node(1, j), node(2, k)];
      point[a] = ends.length ? ends[0] : t0 + h / 2;
      edges.push({ a, idx, out: p === 1 });
      for (const [db, dc] of [[-1, -1], [0, -1], [0, 0], [-1, 0]]) {
        const ci = [...idx];
        ci[b] += db; ci[c] += dc;
        const id = cell(ci);
        for (let x = 0; x < 3; x++) sum[id * 3 + x] += point[x];
        hits[id]++;
      }
    }
  }
  const vertOf = new Int32Array(hits.length).fill(-1), verts = [];
  const vertex = (id) => {
    if (vertOf[id] < 0) { vertOf[id] = verts.length; verts.push([0, 1, 2].map((x) => sum[id * 3 + x] / hits[id])); }
    return vertOf[id];
  };
  const faces = [];
  for (const { a, idx, out } of edges) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    const quad = [[-1, -1], [0, -1], [0, 0], [-1, 0]].map(([db, dc]) => {
      const ci = [...idx];
      ci[b] += db; ci[c] += dc;
      return vertex(cell(ci));
    });
    // In this order the quad faces +a; flip it when the surface faces -a.
    const [q0, q1, q2, q3] = out ? quad : [...quad].reverse();
    if (len(sub(verts[q0], verts[q2])) <= len(sub(verts[q1], verts[q3]))) faces.push([q0, q1, q2], [q0, q2, q3]);
    else faces.push([q0, q1, q3], [q1, q2, q3]);
  }
  return { verts, faces };
}

/** A small binary heap of collapses, cheapest first. */
function heap() {
  const items = [];
  return {
    get size() { return items.length; },
    push(item) {
      items.push(item);
      for (let i = items.length - 1; i > 0;) {
        const up = (i - 1) >> 1;
        if (items[up].cost <= items[i].cost) break;
        [items[up], items[i]] = [items[i], items[up]];
        i = up;
      }
    },
    pop() {
      const top = items[0], last = items.pop();
      if (items.length) {
        items[0] = last;
        for (let i = 0; ;) {
          const l = 2 * i + 1, r = l + 1;
          let min = i;
          if (l < items.length && items[l].cost < items[min].cost) min = l;
          if (r < items.length && items[r].cost < items[min].cost) min = r;
          if (min === i) break;
          [items[min], items[i]] = [items[i], items[min]];
          i = min;
        }
      }
      return top;
    },
  };
}

/** How round a triangle is: 1 for equilateral, 0 for flat. */
function quality(a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), bc = sub(c, b);
  const s = dot(ab, ab) + dot(ac, ac) + dot(bc, bc);
  return s ? (2 * Math.sqrt(3) * len(cross(ab, ac))) / s : 0;
}

/**
 * Collapse edges until about `target` faces are left, keeping the shape
 * (quadric error), never folding a face over or pinching the surface.
 * @param {Indexed} mesh @param {number} target @returns {Indexed}
 */
export function simplify({ verts, faces }, target) {
  verts = verts.map((v) => [...v]);
  faces = faces.map((f) => [...f]);
  const V = verts.length, Q = new Float64Array(V * 10), around = Array.from({ length: V }, () => /** @type {number[]} */ ([]));
  const alive = new Uint8Array(faces.length).fill(1), dead = new Uint8Array(V), stamp = new Int32Array(V);
  const edgeCount = new Map();
  faces.forEach((f, fi) => {
    const [a, b, c] = f.map((v) => verts[v]), nrm = cross(sub(b, a), sub(c, a)), area = len(nrm);
    if (area > 0) {
      const [x, y, z] = nrm.map((v) => v / area), d = -dot([x, y, z], a), q = [x * x, x * y, x * z, x * d, y * y, y * z, y * d, z * z, z * d, d * d];
      for (const v of f) for (let k = 0; k < 10; k++) Q[v * 10 + k] += (q[k] * area) / 2;
    }
    f.forEach((v, k) => {
      around[v].push(fi);
      const w = f[(k + 1) % 3], key = Math.min(v, w) * V + Math.max(v, w);
      edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
    });
  });

  const error = (q, p) => {
    const [x, y, z] = p;
    return q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x + q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y + q[7] * z * z + 2 * q[8] * z + q[9];
  };
  const queue = heap();
  const consider = (u, v) => {
    const q = Array.from({ length: 10 }, (_, k) => Q[u * 10 + k] + Q[v * 10 + k]);
    const pu = verts[u], pv = verts[v], mid = pu.map((x, i) => (x + pv[i]) / 2), span = len(sub(pu, pv));
    const det = q[0] * (q[4] * q[7] - q[5] * q[5]) - q[1] * (q[1] * q[7] - q[5] * q[2]) + q[2] * (q[1] * q[5] - q[4] * q[2]);
    const options = [pu, pv, mid];
    if (Math.abs(det) > 1e-9) {
      // The point of least error: solve the 3 x 3 system by Cramer's rule.
      const r = [-q[3], -q[6], -q[8]], m = [[q[0], q[1], q[2]], [q[1], q[4], q[5]], [q[2], q[5], q[7]]];
      const col = (k) => m.map((row, i) => row.map((x, j) => (j === k ? r[i] : x)));
      const d3 = (a) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
      const best = [0, 1, 2].map((k) => d3(col(k)) / det);
      if (len(sub(best, mid)) < span) options.push(best);
    }
    let pos = mid, cost = Infinity;
    for (const p of options) { const e = error(q, p); if (e < cost) { cost = e; pos = p; } }
    queue.push({ cost: Math.max(0, cost) + SHORT * span ** 4, u, v, su: stamp[u], sv: stamp[v], pos });
  };
  const ring = (v) => new Set(around[v].flatMap((f) => faces[f]).filter((w) => w !== v));
  for (const key of edgeCount.keys()) consider(Math.floor(key / V), key % V);

  let count = faces.length;
  while (count > target && queue.size) {
    const { u, v, su, sv, pos } = queue.pop();
    if (dead[u] || dead[v] || stamp[u] !== su || stamp[v] !== sv) continue;
    const shared = around[u].filter((f) => faces[f].includes(v));
    if (shared.length !== 2) continue;
    const ru = ring(u), common = [...ring(v)].filter((w) => w !== u && ru.has(w));
    if (common.length !== 2) continue; // would pinch the surface
    const moved = [...around[u], ...around[v]].filter((f) => !shared.includes(f));
    const ok = moved.every((f) => {
      const before = faces[f].map((w) => verts[w]), after = faces[f].map((w) => (w === u || w === v ? pos : verts[w]));
      const n0 = cross(sub(before[1], before[0]), sub(before[2], before[0])), n1 = cross(sub(after[1], after[0]), sub(after[2], after[0]));
      return dot(n0, n1) > 0.2 * len(n0) * len(n1) && quality(after[0], after[1], after[2]) > 0.12;
    });
    if (!ok) continue;
    for (const f of shared) alive[f] = 0;
    for (const f of around[v]) faces[f] = faces[f].map((w) => (w === v ? u : w));
    around[u] = [...new Set(moved)];
    around[v] = [];
    dead[v] = 1;
    verts[u] = pos;
    for (let k = 0; k < 10; k++) Q[u * 10 + k] += Q[v * 10 + k];
    stamp[u]++;
    count -= 2;
    for (const w of ring(u)) {
      around[w] = around[w].filter((f) => alive[f]);
      consider(u, w);
    }
  }
  const keep = new Int32Array(V).fill(-1), out = { verts: /** @type {number[][]} */ ([]), faces: /** @type {number[][]} */ ([]) };
  faces.forEach((f, fi) => {
    if (!alive[fi]) return;
    out.faces.push(f.map((v) => {
      if (keep[v] < 0) { keep[v] = out.verts.length; out.verts.push(verts[v]); }
      return keep[v];
    }));
  });
  return out;
}
