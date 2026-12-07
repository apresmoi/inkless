// Model Studio 3D overlays: active shape ghost mesh, TransformControls gizmo
// with drag/rotate snapping, floor grid, and sticker size reference cage.
import * as THREE from "three";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { Vec3 } from "inkless";
import type { ModelShape } from "../state/modelTree";
import { buildGhostObject, disposeGroup, mirrorCombos } from "./shapeGeometry";

const ZERO: Vec3 = [0, 0, 0];

export type GizmoMode = "translate" | "rotate" | "off";
export type GhostTransform = { at?: Vec3; turn?: Vec3 };
export type SnapMm = 0 | 1 | 5 | 10;
export type StickerBox = {
  widthMm: number;
  depthMm: number;
  heightMm: number;
  label: string;
  openDepth?: boolean;
  fits?: boolean;
};

export type ShapeGizmoController = {
  grid: THREE.Group;
  cage: THREE.Group;
  ghostOrigin: THREE.Group;
  transformHelper: THREE.Object3D;
  isDragging: () => boolean;
  getDragOrigin: () => Vec3;
  setEnabled: (enabled: boolean) => void;
  setSnap: (snapMm: SnapMm) => void;
  updateGrid: (showGrid: boolean, snapMm: SnapMm) => void;
  updateStickerBox: (stickerBox: StickerBox | null, origin: Vec3) => void;
  updateGhost: (options: {
    ghost: ModelShape | null;
    ghostVisible: boolean;
    origin: Vec3;
    parentMatrix: THREE.Matrix4 | null;
    gizmo: GizmoMode;
    accentColor: THREE.Color;
  }) => void;
  dispose: () => void;
};

const normDeg = (rad: number) => {
  let d = Math.round(THREE.MathUtils.radToDeg(rad));
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
};

const sameVec = (a: Vec3 | undefined, b: Vec3 | undefined) => !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

export function createShapeGizmo({
  camera,
  domElement,
  content,
  setOrbitEnabled,
  getOrigin,
  getGhost,
  getSnapMm,
  onTransform,
  render,
}: {
  camera: THREE.Camera;
  domElement: HTMLElement;
  content: THREE.Group;
  setOrbitEnabled: (enabled: boolean) => void;
  getOrigin: () => Vec3;
  getGhost: () => ModelShape | null;
  getSnapMm: () => SnapMm;
  onTransform: (patch: GhostTransform, commit: boolean) => void;
  render: () => void;
}): ShapeGizmoController {
  const grid = new THREE.Group();
  const cage = new THREE.Group();
  const ghostOrigin = new THREE.Group();
  const ghostParent = new THREE.Group();
  const ghostPivot = new THREE.Group();
  ghostPivot.rotation.order = "ZYX";
  const ghostBody = new THREE.Group();
  const ghostMirrors = new THREE.Group();
  ghostPivot.add(ghostBody);
  ghostParent.add(ghostPivot, ghostMirrors);
  ghostOrigin.add(ghostParent);

  let dragging = false;
  let dragOrigin: Vec3 = ZERO;
  let lastPatch: GhostTransform | null = null;

  const transform = new TransformControls(camera, domElement);
  transform.setSize(0.85);
  transform.setTranslationSnap(1);
  transform.setRotationSnap(THREE.MathUtils.degToRad(5));
  const transformHelper = transform.getHelper();
  transformHelper.visible = false;

  transform.addEventListener("change", render);
  transform.addEventListener("dragging-changed", (event) => {
    const active = Boolean((event as { value?: unknown }).value);
    dragging = active;
    setOrbitEnabled(!active);
    if (active) {
      dragOrigin = [...getOrigin()] as Vec3;
      lastPatch = null;
    } else {
      content.position.set(0, 0, 0);
      const o = getOrigin();
      ghostOrigin.position.set(-o[0], -o[1], -o[2]);
      const committed = lastPatch;
      lastPatch = null;
      if (committed) onTransform(committed, true);
      const s = getGhost();
      if (s) {
        const at = committed?.at ?? s.at ?? ZERO;
        const turn = committed?.turn ?? s.turn ?? ZERO;
        ghostPivot.position.set(at[0], at[1], at[2]);
        ghostPivot.rotation.set(THREE.MathUtils.degToRad(turn[0]), THREE.MathUtils.degToRad(turn[1]), THREE.MathUtils.degToRad(turn[2]), "ZYX");
      }
      render();
    }
  });

  transform.addEventListener("objectChange", () => {
    if (!dragging) return;
    if (transform.mode === "translate") {
      const p = ghostPivot.position;
      const snap = getSnapMm();
      const q = (n: number) => (snap > 0 ? Math.round(n / snap) * snap : Math.round(n * 2) / 2) || 0;
      const at: Vec3 = [q(p.x), q(p.y), q(p.z)];
      if (sameVec(lastPatch?.at, at)) return;
      lastPatch = { at };
      onTransform({ at }, false);
    } else if (transform.mode === "rotate") {
      const r = ghostPivot.rotation;
      const turn: Vec3 = [normDeg(r.x), normDeg(r.y), normDeg(r.z)];
      if (sameVec(lastPatch?.turn, turn)) return;
      lastPatch = { turn };
      onTransform({ turn }, false);
    }
  });

  return {
    grid,
    cage,
    ghostOrigin,
    transformHelper,
    isDragging: () => dragging,
    getDragOrigin: () => dragOrigin,
    setEnabled: (enabled) => { transform.enabled = enabled; },
    setSnap: (snapMm) => {
      if (snapMm > 0) {
        transform.setTranslationSnap(snapMm);
        transform.setRotationSnap(THREE.MathUtils.degToRad(snapMm >= 5 ? 15 : 5));
      } else {
        transform.setTranslationSnap(null);
        transform.setRotationSnap(null);
      }
    },
    updateGrid: (showGrid, snapMm) => {
      disposeGroup(grid);
      if (showGrid) {
        if (snapMm === 1) {
          const major = new THREE.GridHelper(240, 24, 0x3b4049, 0x2c313a);
          major.rotation.x = Math.PI / 2;
          const minor = new THREE.GridHelper(240, 48, 0x262a32, 0x1e2229);
          minor.rotation.x = Math.PI / 2;
          minor.position.z = -0.02;
          grid.add(minor, major);
        } else if (snapMm === 5) {
          const helper = new THREE.GridHelper(240, 48, 0x3b4049, 0x242830);
          helper.rotation.x = Math.PI / 2;
          grid.add(helper);
        } else if (snapMm === 10) {
          const helper = new THREE.GridHelper(240, 24, 0x3b4049, 0x242830);
          helper.rotation.x = Math.PI / 2;
          grid.add(helper);
        } else {
          const helper = new THREE.GridHelper(240, 24, 0x333841, 0x1e2228);
          helper.rotation.x = Math.PI / 2;
          grid.add(helper);
        }
      }
    },
    updateStickerBox: (stickerBox, origin) => {
      disposeGroup(cage);
      if (stickerBox) {
        cage.position.set(-origin[0], -origin[1], -origin[2]);
        cage.add(buildStickerCage(stickerBox));
      }
    },
    updateGhost: ({ ghost, ghostVisible, origin, parentMatrix, gizmo, accentColor }) => {
      disposeGroup(ghostBody);
      disposeGroup(ghostMirrors);

      if (ghost && ghostVisible) {
        ghostBody.add(buildGhostObject(ghost, { accent: accentColor }));

        if (ghost.mirror?.length) {
          const at = ghost.at ?? ZERO;
          const turn = ghost.turn ?? ZERO;
          for (const signs of mirrorCombos(ghost.mirror)) {
            const clone = new THREE.Group();
            clone.add(buildGhostObject(ghost, { accent: accentColor, opacity: 0.08 }));
            clone.rotation.order = "ZYX";
            clone.rotation.set(THREE.MathUtils.degToRad(turn[0]), THREE.MathUtils.degToRad(turn[1]), THREE.MathUtils.degToRad(turn[2]));
            clone.position.set(at[0], at[1], at[2]);
            const wrap = new THREE.Group();
            wrap.scale.set(signs[0], signs[1], signs[2]);
            wrap.add(clone);
            ghostMirrors.add(wrap);
          }
        }
      }

      if (!dragging) {
        ghostOrigin.position.set(-origin[0], -origin[1], -origin[2]);
        if (parentMatrix) {
          parentMatrix.decompose(ghostParent.position, ghostParent.quaternion, ghostParent.scale);
        } else {
          ghostParent.position.set(0, 0, 0);
          ghostParent.quaternion.identity();
          ghostParent.scale.set(1, 1, 1);
        }
        const at = ghost?.at ?? ZERO;
        const turn = ghost?.turn ?? ZERO;
        ghostPivot.position.set(at[0], at[1], at[2]);
        ghostPivot.rotation.set(THREE.MathUtils.degToRad(turn[0]), THREE.MathUtils.degToRad(turn[1]), THREE.MathUtils.degToRad(turn[2]), "ZYX");
      }

      if (ghost && gizmo !== "off") {
        transform.setMode(gizmo);
        transform.setSpace(gizmo === "translate" ? "world" : "local");
        if (transform.object !== ghostPivot) transform.attach(ghostPivot);
        transformHelper.visible = true;
      } else {
        if (transform.object) transform.detach();
        transformHelper.visible = false;
      }
    },
    dispose: () => {
      transform.detach();
      transform.dispose();
      disposeGroup(grid);
      disposeGroup(cage);
      disposeGroup(ghostBody);
      disposeGroup(ghostMirrors);
    },
  };
}

function buildStickerCage(box: StickerBox) {
  const group = new THREE.Group();
  const { widthMm: w, depthMm: d, heightMm: h, openDepth = false, fits = true } = box;
  const hw = w / 2;
  const hd = d / 2;

  const boxGeo = new THREE.BoxGeometry(w, d, h);
  const edgesGeo = new THREE.EdgesGeometry(boxGeo);
  boxGeo.dispose();
  const wire = new THREE.LineSegments(
    edgesGeo,
    new THREE.LineBasicMaterial({
      color: fits ? 0x34b27f : 0xf0a04b,
      transparent: true,
      opacity: fits ? 0.42 : 0.55,
    }),
  );
  wire.position.set(0, 0, h / 2);
  group.add(wire);

  const axisLine = (pts: number[], color: number) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
  };

  const xPts = [-hw, -hd, 0, hw, -hd, 0];
  for (let x = 10; x < w; x += 10) xPts.push(-hw + x, -hd, 0, -hw + x, -hd - 2, 0);
  group.add(axisLine(xPts, 0xef6b6b));

  const yPts = [-hw, -hd, 0, -hw, hd, 0];
  for (let y = 10; y < d; y += 10) yPts.push(-hw, -hd + y, 0, -hw - 2, -hd + y, 0);
  group.add(axisLine(yPts, 0x5c9ce6));

  const zPts = [-hw, -hd, 0, -hw, -hd, h];
  for (let z = 10; z < h; z += 10) zPts.push(-hw, -hd, z, -hw - 2, -hd, z);
  group.add(axisLine(zPts, 0x34b27f));

  const xLabel = makeAxisLabel(`X ${w} mm`, "#ef6b6b");
  if (xLabel) {
    xLabel.position.set(0, -hd - 4.5, 0);
    group.add(xLabel);
  }
  const yLabel = makeAxisLabel(`Y ${openDepth ? `${d} mm+` : `${d} mm`}`, "#5c9ce6");
  if (yLabel) {
    yLabel.position.set(-hw - 5.5, 0, 0);
    group.add(yLabel);
  }
  const zLabel = makeAxisLabel(`Z ${h} mm`, "#34b27f");
  if (zLabel) {
    zLabel.position.set(-hw - 5.5, -hd, h / 2);
    group.add(zLabel);
  }

  return group;
}

function makeAxisLabel(text: string, color: string): THREE.Sprite | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const font = "600 22px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.font = font;
  const padX = 12;
  const height = 34;
  const width = Math.max(64, Math.ceil(ctx.measureText(text).width) + padX * 2);
  canvas.width = width;
  canvas.height = height;
  ctx.font = font;
  ctx.fillStyle = "rgba(18, 20, 24, 0.88)";
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(1, 1, width - 2, height - 2, 8);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, width / 2, height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(material);
  const worldH = 2.8;
  sprite.scale.set((width / height) * worldH, worldH, 1);
  sprite.renderOrder = 10;
  return sprite;
}
