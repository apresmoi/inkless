// @ts-check
// Built-in models so the console works without a file. Each is a few simple
// solids (turned shapes, boxes, flat plates) that may overlap; the slicer
// joins them. Z is up; units are arbitrary, makeBlueprint scales them.

/** @typedef {number[]} Vec */

/** Names accepted by demoModel. */
export const DEMO_MODELS = /** @type {const} */ (["duck", "rocket", "chair", "dino", "vase"]);

const BUILDERS = {
  // A bath duck: round body, head on a short neck, flat beak and a tail tipped up.
  duck: () => [
    ...ellipsoid([0, 0, 7], [11, 8, 6.5]),
    ...tube([6, 0, 9], [8, 0, 15], 3.8, 3.4),
    ...ellipsoid([8.5, 0, 17.5], [4.8, 4.5, 4.8]),
    ...ellipsoid([13.6, 0, 16.6], [3, 2, 0.9]),
    ...tube([-8, 0, 8], [-13.5, 0, 12.5], 3.6, 0.6),
  ],
  // Body of revolution with an elliptical nose and four fins along the axes.
  rocket: () => [
    ...lathe([[0, 0], [7, 0], [8, 4], [8, 40], ...arc(9).map(([s, c]) => [8 * c, 40 + 20 * s])]),
    ...[0, 90, 180, 270].flatMap((deg) => plate([[5, 0], [13, -4], [13, 5], [5, 16]], 1.6, deg)),
  ],
  // Seat, four legs set in from the edges, and a solid back.
  chair: () => [
    ...box([-10, -10, 18], [10, 10, 21]),
    ...[-7, 3].flatMap((x) => [-7, 3].flatMap((y) => box([x, y, 0], [x + 4, y + 4, 19]))),
    ...box([-10, 7, 20], [10, 10, 40]),
  ],
  // A long-necked dinosaur: egg body, four legs, neck, head and tail.
  dino: () => [
    ...ellipsoid([0, 0, 10], [11, 6, 6.5]),
    ...[-6, 6].flatMap((x) => [-3.5, 3.5].flatMap((y) => tube([x, y, 0], [x, y, 9], 2.2, 2.2))),
    ...tube([8, 0, 12], [16, 0, 23], 3, 2.4),
    ...ellipsoid([18, 0, 24], [3.4, 2.4, 2.2]),
    ...tube([-9, 0, 11], [-26, 0, 5], 3.5, 0.6),
  ],
  // A turned vase: wide belly, narrow neck, a lip at the top.
  vase: () => lathe([[0, 0], [6, 0], [9, 6], [10, 14], [7.5, 24], [5, 30], [5.5, 34], [6.5, 36], [0, 36]]),
};

/** @param {string} name @returns {import("./index.js").Mesh} */
export function demoModel(name) {
  const build = BUILDERS[name];
  if (!build) throw new Error(`demoModel: unknown model "${name}"; try ${DEMO_MODELS.join(", ")}`);
  return { positions: Float32Array.from(build()) };
}

/** [sin, cos] pairs for a quarter turn in `steps` steps. */
const arc = (steps) => Array.from({ length: steps + 1 }, (_, k) => (k === steps ? [1, 0] : [Math.sin((k / steps) * Math.PI / 2), Math.cos((k / steps) * Math.PI / 2)]));

/** @param {number[]} out @param {Vec} a @param {Vec} b @param {Vec} c */
function tri(out, a, b, c) {
  const same = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
  if (!same(a, b) && !same(b, c) && !same(a, c)) out.push(...a, ...b, ...c);
}

/**
 * Turn a profile of [radius, z] points (bottom to top) around the Z axis.
 * Ends with a radius above zero are capped. `place` moves the local result.
 * @param {number[][]} profile @param {(p: Vec) => Vec} [place]
 */
function lathe(profile, place = (p) => p, segments = 24) {
  const rings = profile.map(([r, z]) => Array.from({ length: segments }, (_, k) => {
    const a = (2 * Math.PI * k) / segments;
    return place([r * Math.cos(a), r * Math.sin(a), z]);
  }));
  const out = [];
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < segments; k++) {
    const k1 = (k + 1) % segments;
    tri(out, rings[i][k], rings[i][k1], rings[i + 1][k1]);
    tri(out, rings[i][k], rings[i + 1][k1], rings[i + 1][k]);
  }
  for (const [i, flip] of [[0, true], [rings.length - 1, false]]) {
    const centre = place([0, 0, profile[i][1]]);
    if (profile[i][0] > 0) for (let k = 0; k < segments; k++) {
      const a = rings[i][k], b = rings[i][(k + 1) % segments];
      if (flip) tri(out, centre, b, a); else tri(out, centre, a, b);
    }
  }
  return out;
}

/** @param {Vec} centre @param {Vec} radii */
function ellipsoid(centre, radii) {
  const profile = [...arc(6).reverse().map(([s, c]) => [c, -s]), ...arc(6).slice(1).map(([s, c]) => [c, s])];
  return lathe(profile, ([x, y, z]) => [centre[0] + x * radii[0], centre[1] + y * radii[1], centre[2] + z * radii[2]]);
}

/** A capped cone from point a (radius ra) to point b (radius rb). @param {Vec} a @param {Vec} b */
function tube(a, b, ra, rb) {
  const axis = b.map((v, i) => v - a[i]), len = Math.hypot(...axis), d = axis.map((v) => v / len);
  const helper = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
  const e1 = cross(d, helper), n1 = Math.hypot(...e1), u = e1.map((v) => v / n1), w = cross(d, u);
  return lathe([[ra, 0], [rb, 1]], ([x, y, z]) => a.map((v, i) => v + x * u[i] + y * w[i] + z * axis[i]));
}

/** @param {Vec} lo @param {Vec} hi */
const box = (lo, hi) => plate([[lo[0], lo[2]], [hi[0], lo[2]], [hi[0], hi[2]], [lo[0], hi[2]]], hi[1] - lo[1], 0, (lo[1] + hi[1]) / 2);

/**
 * A flat plate: a convex polygon of [s, z] points given thickness, centred on
 * `t`, then turned `deg` degrees around Z. Fins and boxes.
 * @param {number[][]} poly
 */
function plate(poly, thickness, deg, t = 0) {
  const a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const side = (off) => poly.map(([s, z]) => [s * cos - (t + off) * sin, s * sin + (t + off) * cos, z]);
  const front = side(-thickness / 2), back = side(thickness / 2), out = [];
  for (let k = 1; k + 1 < poly.length; k++) { tri(out, front[0], front[k + 1], front[k]); tri(out, back[0], back[k], back[k + 1]); }
  poly.forEach((_, k) => {
    const k1 = (k + 1) % poly.length;
    tri(out, front[k], front[k1], back[k1]);
    tri(out, front[k], back[k1], back[k]);
  });
  return out;
}
