// Blueprint 3D scene helpers: solid/translucent mesh, flat pieces and unfolded
// nets, outlines, 3D piece badges, hover/selection highlights, and part picking.
import * as THREE from "three";
import type { Mesh, Part } from "inkless";
import { disposeGroup } from "./shapeGeometry";

const INK = 0xeceae4;

type BadgeState = "idle" | "active" | "dim";

export type PartVisual = {
  id: string;
  mesh: THREE.Mesh;
  fillMat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;
  outlineMat: THREE.LineBasicMaterial;
  baseColor: THREE.Color;
  isSurface: boolean;
  badge: THREE.Sprite | null;
  badgeCanvas: HTMLCanvasElement | null;
  badgeTex: THREE.CanvasTexture | null;
  badgeScale: [number, number];
  badgeState: BadgeState;
};

export type PopulatedContent = {
  box: THREE.Box3;
  radius: number;
  solidMode: boolean;
  visuals: PartVisual[];
};

/** Populate the 3D content group with the base mesh and all Blueprint pieces. */
export function populateBlueprintContent(
  content: THREE.Group,
  mesh: Mesh,
  parts: Part[],
  selected: string | null,
  hovered: string | null,
  accentCss: string,
): PopulatedContent {
  disposeGroup(content);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const radius = Math.max(15, box.getSize(new THREE.Vector3()).length() / 2);
  const nets = parts.some((part) => part.surface);
  const solidMode = parts.length === 0;

  if (!nets) {
    content.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial(solidMode
      ? { color: 0x67707d, roughness: 0.68, metalness: 0.08, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }
      : { color: 0x2a2d33, roughness: 0.8, transparent: true, opacity: 0.72, depthWrite: false })));
    content.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({
      color: INK, transparent: true, opacity: solidMode ? 0.55 : 0.35,
    })));
  }

  const visuals: PartVisual[] = [];
  parts.forEach((part, i) => {
    const built = part.surface ? buildNet(part, i, radius, accentCss) : buildPiece(part, radius, accentCss);
    if (built) {
      content.add(built.group);
      visuals.push(built.visual);
    }
  });
  applyPartHighlights(visuals, selected, hovered, accentCss);
  return { box, radius, solidMode, visuals };
}

/** Update every Blueprint piece's fill, outline, and 3D badge in place for hover/selection. */
export function applyPartHighlights(
  visuals: PartVisual[],
  selected: string | null,
  hovered: string | null,
  accentCss: string,
) {
  const focus = hovered ?? selected;
  const accentColor = new THREE.Color(accentCss);
  const hoverColor = accentColor.clone().lerp(new THREE.Color(0xffffff), 0.16);
  for (const v of visuals) {
    const isHov = hovered !== null && v.id === hovered;
    const isSel = selected !== null && v.id === selected;
    const active = isHov || isSel;
    const dim = focus !== null && !active;
    const onColor = isHov ? hoverColor : accentColor;

    if (v.isSurface) {
      v.fillMat.color.copy(active ? onColor : v.baseColor);
      const wantTransparent = dim;
      if (v.fillMat.transparent !== wantTransparent) {
        v.fillMat.transparent = wantTransparent;
        v.fillMat.needsUpdate = true;
      }
      v.fillMat.opacity = dim ? 0.36 : 1;
      v.fillMat.depthWrite = !dim;
      v.outlineMat.color.setHex(active ? 0xffffff : INK);
      v.outlineMat.opacity = dim ? 0.35 : 1;
    } else {
      v.fillMat.color.copy(active ? onColor : v.baseColor);
      v.fillMat.opacity = isHov ? 0.5 : isSel ? 0.4 : dim ? 0.05 : 0.1;
      v.outlineMat.color.copy(active ? onColor : v.baseColor);
      v.outlineMat.opacity = active ? 1 : dim ? 0.3 : 0.75;
    }

    if (v.badge && v.badgeCanvas && v.badgeTex) {
      const nextState: BadgeState = active ? "active" : dim ? "dim" : "idle";
      if ((nextState === "active") !== (v.badgeState === "active")) {
        drawPartBadge(v.badgeCanvas, v.id, nextState === "active", accentCss);
        v.badgeTex.needsUpdate = true;
      }
      v.badgeState = nextState;
      const mat = v.badge.material as THREE.SpriteMaterial;
      mat.depthTest = !active;
      mat.opacity = active ? 1 : dim ? 0.32 : 0.94;
      v.badge.renderOrder = isHov ? 32 : isSel ? 26 : dim ? 8 : 12;
      const scale = isHov ? 1.35 : isSel ? 1.22 : dim ? 0.9 : 1;
      v.badge.scale.set(v.badgeScale[0] * scale, v.badgeScale[1] * scale, 1);
    }
  }
}

/** Raycast hover and click onto Blueprint pieces so 3D faces and stickers highlight together. */
export function attachPartPicker({
  domElement,
  hostElement,
  camera,
  getVisuals,
  isDragging,
  isCamDrag,
  getOnHover,
  getOnSelect,
}: {
  domElement: HTMLElement;
  hostElement: HTMLElement;
  camera: THREE.Camera;
  getVisuals: () => PartVisual[];
  isDragging: () => boolean;
  isCamDrag: () => boolean;
  getOnHover: () => ((id: string | null) => void) | undefined;
  getOnSelect: () => ((id: string | null) => void) | undefined;
}) {
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let lastPickHover: string | null = null;
  let downAt: { x: number; y: number } | null = null;

  const pickPartAt = (e: PointerEvent): string | null => {
    const visuals = getVisuals();
    if (!visuals.length) return null;
    const rect = domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointerNdc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(visuals.map((v) => v.mesh), false);
    const hit = hits[0]?.object?.userData?.partId;
    return typeof hit === "string" ? hit : null;
  };

  const onPointerMove = (e: PointerEvent) => {
    const onHover = getOnHover();
    if (!onHover || isDragging() || isCamDrag() || e.buttons !== 0 || !getVisuals().length) return;
    const hit = pickPartAt(e);
    if (hit !== lastPickHover) {
      lastPickHover = hit;
      onHover(hit);
    }
    if (!e.metaKey && !e.altKey && !e.shiftKey && !e.ctrlKey) hostElement.style.cursor = hit ? "pointer" : "";
  };

  const onPointerLeave = () => {
    if (lastPickHover !== null) {
      lastPickHover = null;
      getOnHover()?.(null);
    }
    if (!isCamDrag()) hostElement.style.cursor = "";
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button === 0 && getVisuals().length && getOnSelect()) downAt = { x: e.clientX, y: e.clientY };
  };

  const onPointerUp = (e: PointerEvent) => {
    if (!downAt) return;
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
    downAt = null;
    if (moved > 5 || e.metaKey || e.altKey || e.shiftKey || e.ctrlKey) return;
    getOnSelect()?.(pickPartAt(e));
  };

  domElement.addEventListener("pointermove", onPointerMove);
  domElement.addEventListener("pointerleave", onPointerLeave);
  domElement.addEventListener("pointerdown", onPointerDown);
  domElement.addEventListener("pointerup", onPointerUp);

  return {
    resetHover: () => { lastPickHover = null; },
    dispose: () => {
      domElement.removeEventListener("pointermove", onPointerMove);
      domElement.removeEventListener("pointerleave", onPointerLeave);
      domElement.removeEventListener("pointerdown", onPointerDown);
      domElement.removeEventListener("pointerup", onPointerUp);
    },
  };
}

/** Piece coordinates [u, v] in 3D: origin + u * frame.u + v * frame.v. */
function placement({ origin, u, v }: NonNullable<Part["frame"]>) {
  const U = new THREE.Vector3(...u);
  const V = new THREE.Vector3(...v);
  return new THREE.Matrix4().makeBasis(U, V, U.clone().cross(V)).setPosition(...(origin as [number, number, number]));
}

/** One unfolded net or panel on the model: faces, outline (weld edges), folds, and a 3D face badge. */
function buildNet(part: Part, index: number, radius: number, accentCss: string): { group: THREE.Group; visual: PartVisual } {
  const surface = part.surface!;
  const folds = !!part.folds;
  const group = new THREE.Group();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(surface, 3));
  geometry.computeVertexNormals();
  const baseColor = new THREE.Color().setHSL((index * 0.381) % 1, 0.22, 0.42);
  const fillMat = new THREE.MeshStandardMaterial({
    color: baseColor.clone(), roughness: 0.85, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  const mesh = new THREE.Mesh(geometry, fillMat);
  mesh.userData.partId = part.id;
  group.add(mesh);

  // Edges used once in the net are its outline; edges used twice are folds.
  const key = (i: number) => `${surface[i].toFixed(3)},${surface[i + 1].toFixed(3)},${surface[i + 2].toFixed(3)}`;
  const uses = new Map<string, { n: number; a: number; b: number }>();
  for (let t = 0; t < surface.length; t += 9) for (let e = 0; e < 3; e++) {
    const a = t + e * 3, b = t + ((e + 1) % 3) * 3, k = [key(a), key(b)].sort().join("|");
    const seen = uses.get(k);
    if (seen) seen.n++; else uses.set(k, { n: 1, a, b });
  }
  const lines = (n: number) => [...uses.values()].filter((u) => (n === 1 ? u.n === 1 : u.n > 1)).flatMap(({ a, b }) => [...surface.subarray(a, a + 3), ...surface.subarray(b, b + 3)]);
  const outlineMat = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 1 });
  const outlineEdges = new THREE.BufferGeometry();
  outlineEdges.setAttribute("position", new THREE.Float32BufferAttribute(lines(1), 3));
  group.add(new THREE.LineSegments(outlineEdges, outlineMat));
  if (folds) {
    const foldEdges = new THREE.BufferGeometry();
    foldEdges.setAttribute("position", new THREE.Float32BufferAttribute(lines(2), 3));
    group.add(new THREE.LineSegments(foldEdges, new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.25 })));
  }

  const anchor = surfaceAnchor(surface, radius);
  const badgeInfo = anchor ? makePartBadge(part.id, radius, accentCss) : null;
  if (badgeInfo && anchor) {
    badgeInfo.sprite.position.copy(anchor);
    group.add(badgeInfo.sprite);
  }
  return {
    group,
    visual: {
      id: part.id,
      mesh,
      fillMat,
      outlineMat,
      baseColor,
      isSurface: true,
      badge: badgeInfo?.sprite ?? null,
      badgeCanvas: badgeInfo?.canvas ?? null,
      badgeTex: badgeInfo?.texture ?? null,
      badgeScale: badgeInfo?.scale ?? [1, 1],
      badgeState: "idle",
    },
  };
}

function buildPiece(part: Part, radius: number, accentCss: string): { group: THREE.Group; visual: PartVisual } | null {
  const group = new THREE.Group();
  const mat = part.frame ? placement(part.frame) : null;
  if (mat) group.applyMatrix4(mat);
  const [outer, ...holes] = part.polygons.map((ring) => ring.map(([u, v]) => new THREE.Vector2(u, v)));
  if (!outer) return null;
  const shape = new THREE.Shape(outer);
  shape.holes = holes.map((ring) => new THREE.Path(ring));
  const fillMat = new THREE.MeshBasicMaterial({
    color: INK, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), fillMat);
  mesh.userData.partId = part.id;
  group.add(mesh);
  const outlineMat = new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.75 });
  for (const ring of part.polygons) {
    group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring.map(([u, v]) => new THREE.Vector3(u, v, 0))), outlineMat));
  }
  const badgeInfo = makePartBadge(part.id, radius, accentCss);
  if (badgeInfo) {
    const [cu, cv] = ringCentroid(part.polygons[0]);
    badgeInfo.sprite.position.set(cu, cv, Math.max(0.6, radius * 0.015));
    group.add(badgeInfo.sprite);
  }
  return {
    group,
    visual: {
      id: part.id,
      mesh,
      fillMat,
      outlineMat,
      baseColor: new THREE.Color(INK),
      isSurface: false,
      badge: badgeInfo?.sprite ?? null,
      badgeCanvas: badgeInfo?.canvas ?? null,
      badgeTex: badgeInfo?.texture ?? null,
      badgeScale: badgeInfo?.scale ?? [1, 1],
      badgeState: "idle",
    },
  };
}

/** 2D polygon centroid (shoelace), falling back to midpoint when degenerate. */
function ringCentroid(ring: number[][]): [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length], f = p[0] * q[1] - q[0] * p[1];
    a += f; cx += (p[0] + q[0]) * f; cy += (p[1] + q[1]) * f;
  }
  if (Math.abs(a) > 1e-6) return [cx / (3 * a), cy / (3 * a)];
  let sx = 0, sy = 0;
  for (const [x, y] of ring) { sx += x; sy += y; }
  return ring.length ? [sx / ring.length, sy / ring.length] : [0, 0];
}

/** 3D point sitting just above the visual center of a panel or curved surface. */
function surfaceAnchor(surface: Float32Array, radius: number): THREE.Vector3 | null {
  let areaSum = 0, cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
  let bestArea = -1, bestCenter = new THREE.Vector3(), bestNorm = new THREE.Vector3(0, 0, 1);
  const tris: { c: THREE.Vector3; n: THREE.Vector3; min: THREE.Vector3; max: THREE.Vector3 }[] = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3(), cr = new THREE.Vector3();

  for (let t = 0; t < surface.length; t += 9) {
    a.set(surface[t], surface[t + 1], surface[t + 2]);
    b.set(surface[t + 3], surface[t + 4], surface[t + 5]);
    c.set(surface[t + 6], surface[t + 7], surface[t + 8]);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    cr.crossVectors(ab, ac);
    const triArea = cr.length() / 2;
    if (triArea <= 1e-6) continue;
    const tc = new THREE.Vector3((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
    const tn = cr.clone().normalize();
    areaSum += triArea;
    cx += tc.x * triArea; cy += tc.y * triArea; cz += tc.z * triArea;
    nx += cr.x; ny += cr.y; nz += cr.z;
    const min = new THREE.Vector3(Math.min(a.x, b.x, c.x) - 2, Math.min(a.y, b.y, c.y) - 2, Math.min(a.z, b.z, c.z) - 2);
    const max = new THREE.Vector3(Math.max(a.x, b.x, c.x) + 2, Math.max(a.y, b.y, c.y) + 2, Math.max(a.z, b.z, c.z) + 2);
    tris.push({ c: tc, n: tn, min, max });
    if (triArea > bestArea) {
      bestArea = triArea;
      bestCenter = tc;
      bestNorm = tn;
    }
  }
  if (areaSum <= 1e-6) return null;
  const badgeH = Math.min(6.2, Math.max(2.2, radius * 0.068));
  const offset = Math.max(1.2, badgeH * 0.55);
  const avgNorm = new THREE.Vector3(nx, ny, nz);
  // Closed curved bands (like a hole cylinder wall) cancel their average normal: anchor on the largest facet instead.
  if (avgNorm.length() < areaSum * 0.25) return bestCenter.clone().addScaledVector(bestNorm, offset);

  const center = new THREE.Vector3(cx / areaSum, cy / areaSum, cz / areaSum);
  avgNorm.normalize();
  const onSurface = tris.some((tri) =>
    center.x >= tri.min.x && center.x <= tri.max.x &&
    center.y >= tri.min.y && center.y <= tri.max.y &&
    center.z >= tri.min.z && center.z <= tri.max.z);
  if (onSurface) return center.addScaledVector(avgNorm, offset);
  // Centroid fell inside a big central hole: snap to the triangle closest to the centroid.
  let nearest = bestCenter, nearestDist = Infinity;
  for (const tri of tris) {
    const d = tri.c.distanceToSquared(center);
    if (d < nearestDist) { nearestDist = d; nearest = tri.c; }
  }
  return nearest.clone().addScaledVector(avgNorm, offset);
}

function drawPartBadge(canvas: HTMLCanvasElement, text: string, active: boolean, accentColor: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = active ? accentColor : "rgba(16, 19, 24, 0.84)";
  ctx.strokeStyle = active ? "#ffffff" : "rgba(236, 234, 228, 0.45)";
  ctx.lineWidth = active ? 3 : 2;
  ctx.beginPath();
  ctx.roundRect(2, 2, width - 4, height - 4, 10);
  ctx.fill();
  ctx.stroke();
  ctx.font = "700 24px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = active ? "#0e1211" : "#f3f2ed";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, width / 2, height / 2 + 1);
}

function makePartBadge(
  text: string,
  radius: number,
  accentCss: string,
): { sprite: THREE.Sprite; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; scale: [number, number] } | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.font = "700 24px ui-monospace, SFMono-Regular, Menlo, monospace";
  const height = 38;
  const width = Math.max(46, Math.ceil(ctx.measureText(text).width) + 22);
  canvas.width = width;
  canvas.height = height;
  drawPartBadge(canvas, text, false, accentCss);
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: true, depthWrite: false, opacity: 0.94 });
  const sprite = new THREE.Sprite(material);
  const worldH = Math.min(6.2, Math.max(2.2, radius * 0.068));
  const scale: [number, number] = [(width / height) * worldH, worldH];
  sprite.scale.set(scale[0], scale[1], 1);
  sprite.renderOrder = 12;
  return { sprite, canvas, texture, scale };
}
