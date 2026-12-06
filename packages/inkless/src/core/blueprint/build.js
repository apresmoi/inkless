// @ts-check
// Build a model from shapes, like a small CAD: boxes, cylinders and cones,
// spheres, extruded and revolved profiles, each added to the model, cut out of
// it, or kept where it overlaps (constructive solid geometry), in list order.
// Manifold (the engine OpenSCAD uses) does the solid booleans; it loads as
// WebAssembly on first use.

/** @typedef {import("./index.js").Mesh} Mesh @typedef {[number, number]} Vec2 @typedef {[number, number, number]} Vec3 */
/**
 * A flat outline in mm, for extrude (X, Y) and revolve (X = radius, Y = height).
 * @typedef {{ shape: "rect", size: Vec2 }
 *   | { shape: "circle", d: number }
 *   | { shape: "polygon", sides: number, d: number }
 *   | { shape: "star", points: number, d: number, inner: number }
 *   | { shape: "points", points: Vec2[] }} Profile
 */
/**
 * One step of the model, in mm and degrees. Every shape stands centred on its
 * spot: its base on z = 0, then it is turned (X, then Y, then Z) and moved to `at`.
 * @typedef {{ kind: "box", size: Vec3 }
 *   | { kind: "cylinder", d: number, h: number, top?: number, sides?: number }
 *   | { kind: "sphere", d: number }
 *   | { kind: "extrude", profile: Profile, h: number, from?: "base" | "center", twist?: number, scale?: number }
 *   | { kind: "revolve", profile: Profile, r?: number, angle?: number }
 *   | { kind: "group", shapes: Shape[] }} ShapeBody
 * @typedef {ShapeBody & { id?: string, hidden?: boolean, op?: "add" | "cut" | "keep", at?: Vec3, turn?: Vec3, mirror?: ("x" | "y" | "z")[], name?: string }} Shape
 *   op: add (join, the default), cut (remove from what is there), keep (only where it overlaps what is there).
 *   cylinder.top: the top diameter, 0 for a cone (default d). sides: facets around (default smooth).
 *   extrude.from: base (up from the outline, default) or center (half each way). twist: degrees turned
 *   from bottom to top. scale: the top's size against the bottom (0 for a point, default 1).
 *   revolve: the profile (X out from the axis, Y up) turns about Z; r moves it r mm out from the axis
 *   (a circle with r makes a ring), angle: degrees around (default 360). mirror: also add a copy mirrored across x = 0, y = 0 or z = 0.
 * @typedef {{ shapes: Shape[] }} BuildDoc
 */

export const SHAPE_KINDS = /** @type {const} */ (["box", "cylinder", "sphere", "extrude", "revolve", "group"]);
export const SHAPE_OPS = /** @type {const} */ (["add", "cut", "keep"]);
export const PROFILE_SHAPES = /** @type {const} */ (["rect", "circle", "polygon", "star", "points"]);
const SMOOTH = 64; // segments around a round shape
const MIN_MM = 0.1, MAX_MM = 2000;
const MAX_DEPTH = 12;

const num = (v, fallback, lo = MIN_MM, hi = MAX_MM) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : fallback);
const vec = (v, fallback, lo = -MAX_MM, hi = MAX_MM) => /** @type {Vec3} */ ([0, 1, 2].map((i) => num(v?.[i], fallback[i], lo, hi)));

/** @param {any} p @returns {Profile} */
function normalizeProfile(p) {
  const shape = PROFILE_SHAPES.includes(p?.shape) ? p.shape : "rect";
  if (shape === "circle") return { shape, d: num(p.d, 20) };
  if (shape === "polygon") return { shape, sides: Math.round(num(p.sides, 6, 3, 64)), d: num(p.d, 20) };
  if (shape === "star") return { shape, points: Math.round(num(p.points, 5, 3, 32)), d: num(p.d, 30), inner: num(p.inner, 0.5, 0.05, 0.95) };
  if (shape === "points") {
    const points = (Array.isArray(p.points) ? p.points : []).map((q) => /** @type {Vec2} */ ([num(q?.[0], 0, -MAX_MM), num(q?.[1], 0, -MAX_MM)]));
    if (points.length >= 3) return { shape, points };
    return { shape: "rect", size: [20, 20] };
  }
  return { shape: "rect", size: [num(p?.size?.[0], 20), num(p?.size?.[1], 20)] };
}

/**
 * Normalize a list of shapes recursively, clamping group nesting depth.
 * @param {any} list @param {number} depth @returns {Shape[]}
 */
function normalizeShapes(list, depth) {
  return (Array.isArray(list) ? list : [])
    .filter((s) => SHAPE_KINDS.includes(s?.kind) && !(s.kind === "group" && depth >= MAX_DEPTH))
    .map((s) => {
      /** @type {any} */
      const out = { kind: s.kind, op: SHAPE_OPS.includes(s.op) ? s.op : "add", at: vec(s.at, [0, 0, 0]), turn: vec(s.turn, [0, 0, 0], -360, 360) };
      if (typeof s.id === "string" && s.id) out.id = s.id.slice(0, 40);
      if (typeof s.name === "string" && s.name) out.name = s.name.slice(0, 40);
      if (s.hidden === true) out.hidden = true;
      const mirror = (Array.isArray(s.mirror) ? s.mirror : []).filter((a) => ["x", "y", "z"].includes(a));
      if (mirror.length) out.mirror = [...new Set(mirror)];
      if (s.kind === "box") out.size = vec(s.size, [20, 20, 20], MIN_MM);
      if (s.kind === "cylinder") {
        Object.assign(out, { d: num(s.d, 20), h: num(s.h, 20) });
        if (s.top !== undefined) out.top = num(s.top, out.d, 0);
        if (s.sides !== undefined) out.sides = Math.round(num(s.sides, SMOOTH, 3, 128));
      }
      if (s.kind === "sphere") out.d = num(s.d, 20);
      if (s.kind === "extrude") {
        Object.assign(out, { profile: normalizeProfile(s.profile), h: num(s.h, 10) });
        if (s.from === "center") out.from = "center";
        if (s.twist) out.twist = num(s.twist, 0, -720, 720);
        if (s.scale !== undefined && Number(s.scale) !== 1) out.scale = num(s.scale, 1, 0, 10);
      }
      if (s.kind === "revolve") {
        out.profile = normalizeProfile(s.profile ?? { shape: "points", points: [[0, 0], [10, 0], [10, 20], [0, 20]] });
        if (s.r) out.r = num(s.r, 0, 0);
        if (s.angle !== undefined && Number(s.angle) !== 360) out.angle = num(s.angle, 360, 1, 360);
      }
      if (s.kind === "group") out.shapes = normalizeShapes(s.shapes, depth + 1);
      return out;
    });
}

/**
 * Fill defaults and clamp every number, so any JSON (a link, an agent) builds.
 * @param {any} doc @returns {BuildDoc}
 */
export function normalizeBuild(doc) {
  return { shapes: normalizeShapes(doc?.shapes, 0) };
}

/** @type {Promise<any> | undefined} */
let loading;
/**
 * Load the solid engine once. In a browser, pass where its .wasm is served
 * (`locateFile`); in Node it is found next to the package.
 * @param {{ wasmUrl?: string }} [options]
 */
export function loadBuilder(options = {}) {
  loading ??= import("manifold-3d").then(async ({ default: Module }) => {
    const wasm = await Module(options.wasmUrl ? { locateFile: () => options.wasmUrl } : {});
    wasm.setup();
    return wasm;
  }).catch((e) => {
    loading = undefined;
    throw e;
  });
  return loading;
}

/**
 * The model the shapes make, as a triangle soup in mm (Z up), ready for makeBlueprint.
 * @param {any} wasm  from loadBuilder() @param {BuildDoc} input
 * @returns {Mesh & { sizeMm: number[] }}
 */
export function buildModel(wasm, input) {
  const { Manifold, CrossSection } = wasm;
  const doc = normalizeBuild(input);
  if (!doc.shapes.length) throw new Error("build: add a shape first");
  const made = []; // every engine object, freed at the end
  const keep = (x) => (made.push(x), x);
  try {
    /** @param {Profile} p */
    const outline = (p) => {
      if (p.shape === "rect") return keep(CrossSection.square(p.size, true));
      if (p.shape === "circle") return keep(CrossSection.circle(p.d / 2, SMOOTH));
      if (p.shape === "polygon") return keep(CrossSection.circle(p.d / 2, p.sides));
      if (p.shape === "star") {
        const n = p.points * 2, pts = Array.from({ length: n }, (_, i) => {
          const r = (i % 2 ? p.inner : 1) * (p.d / 2), a = Math.PI / 2 + (i * Math.PI) / p.points;
          return [r * Math.cos(a), r * Math.sin(a)];
        });
        return keep(CrossSection.ofPolygons([pts]));
      }
      return keep(CrossSection.ofPolygons([p.points], "EvenOdd"));
    };
    /** @param {any} s */
    const solid = (s) => {
      if (s.kind === "box") return keep(keep(Manifold.cube(s.size, true)).translate([0, 0, s.size[2] / 2]));
      if (s.kind === "cylinder") return keep(Manifold.cylinder(s.h, s.d / 2, (s.top ?? s.d) / 2, s.sides ?? SMOOTH, false));
      if (s.kind === "sphere") return keep(keep(Manifold.sphere(s.d / 2, SMOOTH)).translate([0, 0, s.d / 2]));
      if (s.kind === "extrude") {
        return keep(outline(s.profile).extrude(s.h, s.twist ? Math.ceil(Math.abs(s.twist) / 5) : 0, s.twist ?? 0, [s.scale ?? 1, s.scale ?? 1], s.from === "center"));
      }
      const flat = outline(s.profile), low = flat.bounds().min[1];
      return keep(keep(flat.translate([s.r ?? 0, -low])).revolve(SMOOTH, s.angle ?? 360));
    };
    /** @param {Shape[]} shapes */
    const evalShapes = (shapes) => {
      /** @type {any} */
      let model = null;
      for (const s of shapes) {
        if (s.hidden) continue;
        const raw = s.kind === "group" ? evalShapes(s.shapes) : solid(s);
        if (!raw || raw.isEmpty()) continue;
        let part = keep(keep(raw.rotate(s.turn)).translate(s.at));
        for (const axis of s.mirror ?? []) {
          const normal = /** @type {Vec3} */ ([axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, axis === "z" ? 1 : 0]);
          part = keep(part.add(keep(part.mirror(normal))));
        }
        if (!model) model = s.op === "add" ? part : null;
        else model = keep(s.op === "cut" ? model.subtract(part) : s.op === "keep" ? model.intersect(part) : model.add(part));
      }
      return model;
    };
    const model = evalShapes(doc.shapes);
    if (!model || model.isEmpty()) throw new Error("build: nothing is left; the first shape must add, and cuts must leave something");
    const mesh = model.getMesh(), stride = mesh.numProp, tri = mesh.triVerts, vp = mesh.vertProperties;
    const positions = new Float32Array(tri.length * 3);
    for (let i = 0; i < tri.length; i++) for (let a = 0; a < 3; a++) positions[i * 3 + a] = vp[tri[i] * stride + a];
    const box = model.boundingBox();
    return { positions, sizeMm: [0, 1, 2].map((a) => box.max[a] - box.min[a]) };
  } finally {
    for (const x of new Set(made)) x.delete?.();
  }
}
