// Lightweight Three.js preview geometry for the active builder shape or group.
// Matches the exact coordinate frame of core/blueprint/build.js (mm, Z up, base at z = 0).
import * as THREE from "three";
import type { Profile, Shape, Vec2, Vec3 } from "inkless";
import type { MirrorAxis, ModelShape, ShapeOp } from "../state";

const SEGMENTS = 32;
const ZERO: Vec3 = [0, 0, 0];

export type GhostStyle = {
  accent?: THREE.Color;
  fill?: THREE.Color;
  wire?: THREE.Color;
  opacity?: number;
};

/** Same origin fitSize subtracts from a mesh: centered in X/Y, standing on min Z. */
export function meshOrigin(positions: Float32Array): Vec3 {
  if (!positions.length) return [0, 0, 0];
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, minZ];
}

function profilePoints(p: Profile): Vec2[] {
  if (p.shape === "rect") {
    const hw = Math.max(0.1, p.size[0]) / 2, hd = Math.max(0.1, p.size[1]) / 2;
    return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  }
  if (p.shape === "circle") {
    const r = Math.max(0.1, p.d) / 2;
    return Array.from({ length: SEGMENTS }, (_, i) => {
      const a = (i / SEGMENTS) * Math.PI * 2;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
  }
  if (p.shape === "polygon") {
    const sides = Math.max(3, Math.round(p.sides)), r = Math.max(0.1, p.d) / 2;
    return Array.from({ length: sides }, (_, i) => {
      const a = (i / sides) * Math.PI * 2;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
  }
  if (p.shape === "star") {
    const pts = Math.max(3, Math.round(p.points)), r = Math.max(0.1, p.d) / 2;
    return Array.from({ length: pts * 2 }, (_, i) => {
      const rad = (i % 2 ? p.inner : 1) * r;
      const a = Math.PI / 2 + (i * Math.PI) / pts;
      return [rad * Math.cos(a), rad * Math.sin(a)];
    });
  }
  return p.points.length >= 3 ? p.points : [[-10, -10], [10, -10], [10, 10], [-10, 10]];
}

function extrudeGeometry(pts: Vec2[], h: number, from: "base" | "center", twistDeg: number, topScale: number): THREE.BufferGeometry {
  const height = Math.max(0.1, h);
  const z0 = from === "center" ? -height / 2 : 0;
  const layers = twistDeg ? Math.max(1, Math.ceil(Math.abs(twistDeg) / 10)) : 1;
  const twistRad = THREE.MathUtils.degToRad(twistDeg);
  const verts: number[] = [];

  const ring = (t: number): Vec3[] => {
    const s = 1 + (topScale - 1) * t;
    const a = twistRad * t;
    const c = Math.cos(a), si = Math.sin(a);
    const z = z0 + height * t;
    return pts.map(([x, y]) => [(x * c - y * si) * s, (x * si + y * c) * s, z]);
  };

  const rings = Array.from({ length: layers + 1 }, (_, k) => ring(k / layers));
  const n = pts.length;
  for (let k = 0; k < layers; k++) {
    const lo = rings[k], hi = rings[k + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      verts.push(...lo[i], ...lo[j], ...hi[j], ...lo[i], ...hi[j], ...hi[i]);
    }
  }
  const tris = THREE.ShapeUtils.triangulateShape(pts.map(([x, y]) => new THREE.Vector2(x, y)), []);
  const bot = rings[0], top = rings[layers];
  for (const [a, b, c] of tris) {
    verts.push(...bot[c], ...bot[b], ...bot[a]);
    if (topScale > 0) verts.push(...top[a], ...top[b], ...top[c]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

function revolveGeometry(pts: Vec2[], radiusOffset: number, angleDeg: number): THREE.BufferGeometry {
  const minY = Math.min(...pts.map(([, y]) => y));
  const shifted = pts.map(([x, y]): Vec2 => [Math.max(0, x + radiusOffset), y - minY]);
  const clamped = Math.min(360, Math.max(1, angleDeg));
  const full = clamped >= 360;
  const steps = Math.max(4, Math.round((clamped / 360) * SEGMENTS));
  const maxRad = THREE.MathUtils.degToRad(clamped);
  const verts: number[] = [];

  const slice = (k: number): Vec3[] => {
    const a = (k / steps) * maxRad;
    const c = Math.cos(a), s = Math.sin(a);
    return shifted.map(([rx, rz]) => [rx * c, rx * s, rz]);
  };

  const slices = Array.from({ length: steps + 1 }, (_, k) => slice(k));
  const n = shifted.length;
  for (let k = 0; k < steps; k++) {
    const a = slices[k], b = slices[k + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      verts.push(...a[i], ...b[i], ...b[j], ...a[i], ...b[j], ...a[j]);
    }
  }
  if (!full) {
    const tris = THREE.ShapeUtils.triangulateShape(shifted.map(([x, y]) => new THREE.Vector2(x, y)), []);
    const start = slices[0], end = slices[steps];
    for (const [a, b, c] of tris) {
      verts.push(...start[c], ...start[b], ...start[a]);
      verts.push(...end[a], ...end[b], ...end[c]);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Local Z-up preview geometry for one Shape (before turn, at, and mirror). */
export function buildShapeGeometry(s: Shape): THREE.BufferGeometry {
  if (s.kind === "box") {
    const w = Math.max(0.1, s.size[0]), d = Math.max(0.1, s.size[1]), h = Math.max(0.1, s.size[2]);
    return new THREE.BoxGeometry(w, d, h).translate(0, 0, h / 2);
  }
  if (s.kind === "cylinder") {
    const rBot = Math.max(0.1, s.d) / 2;
    const rTop = Math.max(0, s.top ?? s.d) / 2;
    const h = Math.max(0.1, s.h);
    const segs = Math.min(48, Math.max(3, Math.round(s.sides ?? SEGMENTS)));
    return new THREE.CylinderGeometry(rTop, rBot, h, segs).rotateX(Math.PI / 2).translate(0, 0, h / 2);
  }
  if (s.kind === "sphere") {
    const r = Math.max(0.1, s.d) / 2;
    return new THREE.SphereGeometry(r, 28, 18).translate(0, 0, r);
  }
  if (s.kind === "extrude") {
    return extrudeGeometry(profilePoints(s.profile), s.h, s.from ?? "base", s.twist ?? 0, s.scale ?? 1);
  }
  if (s.kind === "revolve") {
    return revolveGeometry(profilePoints(s.profile), s.r ?? 0, s.angle ?? 360);
  }
  return new THREE.BufferGeometry();
}

/** Non-identity sign combinations generated by sequential mirror axes. */
export function mirrorCombos(axes: readonly MirrorAxis[]): Vec3[] {
  let combos: Vec3[] = [[1, 1, 1]];
  for (const axis of axes) {
    const i = axis === "x" ? 0 : axis === "y" ? 1 : 2;
    combos = [
      ...combos,
      ...combos.map((c): Vec3 => [i === 0 ? -c[0] : c[0], i === 1 ? -c[1] : c[1], i === 2 ? -c[2] : c[2]]),
    ];
  }
  return combos.slice(1);
}

function opColors(op: ShapeOp, accent?: THREE.Color): { fill: THREE.Color; wire: THREE.Color; opacity: number } {
  if (op === "cut") return { fill: new THREE.Color(0xef5350), wire: new THREE.Color(0xff8a80), opacity: 0.22 };
  if (op === "keep") return { fill: new THREE.Color(0x5c9ce6), wire: new THREE.Color(0x90caf9), opacity: 0.14 };
  const base = accent ? accent.clone() : new THREE.Color(0x34b27f);
  return { fill: base, wire: base.clone(), opacity: 0.14 };
}

/** Translucent fill plus crisp and X-ray edges so a cutout inside a solid stays visible. */
function ghostVisual(geo: THREE.BufferGeometry, fill: THREE.Color, wire: THREE.Color, opacity: number): THREE.Group {
  const group = new THREE.Group();
  const solid = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    color: fill, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
  }));
  solid.renderOrder = 2;
  const edgesGeo = new THREE.EdgesGeometry(geo, 25);
  const front = new THREE.LineSegments(edgesGeo, new THREE.LineBasicMaterial({
    color: wire, transparent: true, opacity: 0.92, depthWrite: false,
  }));
  front.renderOrder = 3;
  const xray = new THREE.LineSegments(edgesGeo.clone(), new THREE.LineBasicMaterial({
    color: wire, transparent: true, opacity: 0.3, depthTest: false, depthWrite: false,
  }));
  xray.renderOrder = 3;
  group.add(solid, front, xray);
  return group;
}

/**
 * Recursive Three.js ghost preview for one leaf shape or group (in the shape's
 * own local frame, before its own turn/at/mirror).
 */
export function buildGhostObject(shape: ModelShape, style: GhostStyle = {}): THREE.Group {
  const op = shape.op ?? "add";
  const defaults = opColors(op, style.accent);
  const fill = style.fill ?? defaults.fill;
  const wire = style.wire ?? defaults.wire;
  const opacity = style.opacity ?? defaults.opacity;

  if (shape.kind === "group") {
    const root = new THREE.Group();
    for (const child of shape.shapes) {
      if (child.hidden) continue;
      const childOp = child.op ?? "add";
      const childStyle: GhostStyle = childOp === "add"
        ? { accent: style.accent, fill, wire, opacity }
        : { accent: style.accent, opacity: style.opacity };
      const place = (obj: THREE.Group) => {
        const pivot = new THREE.Group();
        const at = child.at ?? ZERO;
        const turn = child.turn ?? ZERO;
        pivot.rotation.order = "ZYX";
        pivot.rotation.set(THREE.MathUtils.degToRad(turn[0]), THREE.MathUtils.degToRad(turn[1]), THREE.MathUtils.degToRad(turn[2]));
        pivot.position.set(at[0], at[1], at[2]);
        pivot.add(obj);
        return pivot;
      };
      root.add(place(buildGhostObject(child, childStyle)));
      if (child.mirror?.length) {
        const mirrorStyle: GhostStyle = { ...childStyle, opacity: Math.min(opacity, 0.08) };
        for (const signs of mirrorCombos(child.mirror)) {
          const wrap = new THREE.Group();
          wrap.scale.set(signs[0], signs[1], signs[2]);
          wrap.add(place(buildGhostObject(child, mirrorStyle)));
          root.add(wrap);
        }
      }
    }
    return root;
  }

  const geo = buildShapeGeometry(shape as Shape);
  return ghostVisual(geo, fill, wire, opacity);
}

// Materials are freed a moment late. three.js drops a compiled shader when the
// last material using it is disposed, so freeing the old materials before the
// replacements draw made every edit recompile every shader (the editor's lag).
let doomed: THREE.Material[] = [];
let sweep: ReturnType<typeof setTimeout> | null = null;
function disposeMaterial(mat: THREE.Material | THREE.Material[] | undefined) {
  if (!mat) return;
  if (Array.isArray(mat)) {
    mat.forEach(disposeMaterial);
    return;
  }
  doomed.push(mat);
  sweep ??= setTimeout(() => {
    const now = doomed;
    doomed = [];
    sweep = null;
    for (const m of now) {
      (m as THREE.Material & { map?: THREE.Texture | null }).map?.dispose();
      m.dispose();
    }
  }, 0);
}

/** Dispose all geometries, materials, and textures in a Three.js group, then clear it. */
export function disposeGroup(group: THREE.Group) {
  group.traverse((obj) => {
    const item = obj as THREE.Mesh;
    item.geometry?.dispose();
    disposeMaterial(item.material as THREE.Material | THREE.Material[] | undefined);
  });
  group.clear();
}
