// The 3D view: the model and every flat piece where it sits, the selected one
// in the accent color. In shape-builder mode, also renders a live ghost of the
// active shape (red for cuts, green for adds) with 3D move/turn handles.
// Drag to orbit, wheel to zoom. Renders only when something changes.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import type { Mesh, Part, Vec3 } from "inkless";
import type { ModelShape } from "../model/tree";
import { buildGhostObject, mirrorCombos } from "./shapeGeometry";

/** The theme's accent (CSS --accent), so the 3D view follows the page's colors. */
const accent = () => new THREE.Color(getComputedStyle(document.querySelector(".inkless-console") ?? document.documentElement).getPropertyValue("--accent").trim() || "#34b27f");
const INK = 0xeceae4;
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

type View = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  transform: TransformControls;
  transformHelper: THREE.Object3D;
  model: THREE.Group;
  content: THREE.Group;
  grid: THREE.Group;
  cage: THREE.Group;
  ghostOrigin: THREE.Group;
  ghostParent: THREE.Group;
  ghostPivot: THREE.Group;
  ghostBody: THREE.Group;
  ghostMirrors: THREE.Group;
  render: () => void;
};

const normDeg = (rad: number) => {
  let d = Math.round(THREE.MathUtils.radToDeg(rad));
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
};

const sameVec = (a: Vec3 | undefined, b: Vec3 | undefined) => !!a && !!b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * mesh and parts share the blueprint frame: millimetres, Z up. `frame` changes
 * when the camera should aim again (a new model or height).
 */
export function ModelView({
  mesh, parts = [], selected = null, frame,
  ghost = null, ghostVisible = true, origin = ZERO, parentMatrix = null, gizmo = "off", onTransform,
  snapMm = 1, stickerBox = null,
}: {
  mesh: Mesh | null;
  parts?: Part[];
  selected?: string | null;
  frame: string;
  ghost?: ModelShape | null;
  ghostVisible?: boolean;
  origin?: Vec3;
  parentMatrix?: THREE.Matrix4 | null;
  gizmo?: GizmoMode;
  onTransform?: (patch: GhostTransform, commit: boolean) => void;
  snapMm?: SnapMm;
  stickerBox?: StickerBox | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<View | null>(null);
  const framed = useRef("");
  const dragging = useRef(false);
  const dragOrigin = useRef<Vec3>(ZERO);
  const originRef = useRef<Vec3>(origin);
  const ghostRef = useRef<ModelShape | null>(ghost);
  const onTransformRef = useRef(onTransform);
  const snapMmRef = useRef<SnapMm>(snapMm);
  const lastPatch = useRef<GhostTransform | null>(null);
  const [noGl, setNoGl] = useState(false);

  originRef.current = origin;
  ghostRef.current = ghost;
  onTransformRef.current = onTransform;
  snapMmRef.current = snapMm;

  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setNoGl(true);
      return;
    }
    renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x303030, 2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1, 2, 1.5);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    const controls = new OrbitControls(camera, renderer.domElement);
    const model = new THREE.Group();
    model.rotation.x = -Math.PI / 2; // the blueprint stands on Z; three.js stands on Y
    const content = new THREE.Group();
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
    model.add(grid, cage, content, ghostOrigin);
    scene.add(model);

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSize(0.85);
    transform.setTranslationSnap(1);
    transform.setRotationSnap(THREE.MathUtils.degToRad(5));
    const transformHelper = transform.getHelper();
    transformHelper.visible = false;
    scene.add(transformHelper);

    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);
    transform.addEventListener("change", render);
    transform.addEventListener("dragging-changed", (event) => {
      const active = Boolean((event as { value?: unknown }).value);
      dragging.current = active;
      controls.enabled = !active;
      if (active) {
        dragOrigin.current = [...originRef.current] as Vec3;
        lastPatch.current = null;
      } else {
        content.position.set(0, 0, 0);
        const o = originRef.current;
        ghostOrigin.position.set(-o[0], -o[1], -o[2]);
        const committed = lastPatch.current;
        lastPatch.current = null;
        if (committed) onTransformRef.current?.(committed, true);
        const s = ghostRef.current;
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
      if (!dragging.current) return;
      if (transform.mode === "translate") {
        const p = ghostPivot.position;
        const snap = snapMmRef.current;
        const q = (n: number) => (snap > 0 ? Math.round(n / snap) * snap : Math.round(n * 2) / 2) || 0;
        const at: Vec3 = [q(p.x), q(p.y), q(p.z)];
        if (sameVec(lastPatch.current?.at, at)) return;
        lastPatch.current = { at };
        onTransformRef.current?.({ at }, false);
      } else if (transform.mode === "rotate") {
        const r = ghostPivot.rotation;
        const turn: Vec3 = [normDeg(r.x), normDeg(r.y), normDeg(r.z)];
        if (sameVec(lastPatch.current?.turn, turn)) return;
        lastPatch.current = { turn };
        onTransformRef.current?.({ turn }, false);
      }
    });

    // Holding Command/Alt/Shift/Ctrl bypasses the 3D handles so dragging anywhere
    // navigates the camera: Cmd or Alt orbits (rotates), Shift or Cmd+Shift pans.
    let camDrag = false;
    const applyCameraMod = (mods: { metaKey: boolean; altKey: boolean; shiftKey: boolean; ctrlKey: boolean }) => {
      if (dragging.current) return;
      const held = mods.metaKey || mods.altKey || mods.shiftKey || mods.ctrlKey;
      transform.enabled = !held && !camDrag;
      if (held) {
        const orbit = (mods.metaKey || mods.altKey) && !mods.shiftKey && !mods.ctrlKey;
        // OrbitControls flips MOUSE.PAN + metaKey into ROTATE, and MOUSE.ROTATE + shift/ctrl into PAN.
        controls.mouseButtons.LEFT = orbit && mods.metaKey ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
        el.style.cursor = orbit ? "grab" : "move";
      } else if (!camDrag) {
        controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
        el.style.cursor = "";
      }
    };
    const onPointerDownCapture = (e: PointerEvent) => {
      applyCameraMod(e);
      if (e.metaKey || e.altKey || e.shiftKey || e.ctrlKey) camDrag = true;
    };
    const onPointerUpWin = () => {
      if (!camDrag) return;
      camDrag = false;
      transform.enabled = true;
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      el.style.cursor = "";
    };
    const onKeyMod = (e: KeyboardEvent) => applyCameraMod(e);
    const onBlur = () => {
      camDrag = false;
      transform.enabled = true;
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      el.style.cursor = "";
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDownCapture, { capture: true });
    window.addEventListener("pointerup", onPointerUpWin);
    window.addEventListener("keydown", onKeyMod);
    window.addEventListener("keyup", onKeyMod);
    window.addEventListener("blur", onBlur);

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    view.current = { renderer, scene, camera, controls, transform, transformHelper, model, content, grid, cage, ghostOrigin, ghostParent, ghostPivot, ghostBody, ghostMirrors, render };
    resize();
    return () => {
      observer.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDownCapture, { capture: true });
      window.removeEventListener("pointerup", onPointerUpWin);
      window.removeEventListener("keydown", onKeyMod);
      window.removeEventListener("keyup", onKeyMod);
      window.removeEventListener("blur", onBlur);
      el.style.cursor = "";
      transform.detach();
      transform.dispose();
      controls.dispose();
      clear(content);
      clear(grid);
      clear(cage);
      clear(ghostBody);
      clear(ghostMirrors);
      renderer.dispose();
      renderer.domElement.remove();
      view.current = null;
    };
  }, []);

  const showGrid = parts.length === 0 && !!mesh;

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    if (snapMm > 0) {
      v.transform.setTranslationSnap(snapMm);
      v.transform.setRotationSnap(THREE.MathUtils.degToRad(snapMm >= 5 ? 15 : 5));
    } else {
      v.transform.setTranslationSnap(null);
      v.transform.setRotationSnap(null);
    }
  }, [snapMm]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    clear(v.grid);
    if (showGrid) {
      if (snapMm === 1) {
        const major = new THREE.GridHelper(240, 24, 0x3b4049, 0x2c313a);
        major.rotation.x = Math.PI / 2;
        const minor = new THREE.GridHelper(240, 48, 0x262a32, 0x1e2229);
        minor.rotation.x = Math.PI / 2;
        minor.position.z = -0.02;
        v.grid.add(minor, major);
      } else if (snapMm === 5) {
        const grid = new THREE.GridHelper(240, 48, 0x3b4049, 0x242830);
        grid.rotation.x = Math.PI / 2;
        v.grid.add(grid);
      } else if (snapMm === 10) {
        const grid = new THREE.GridHelper(240, 24, 0x3b4049, 0x242830);
        grid.rotation.x = Math.PI / 2;
        v.grid.add(grid);
      } else {
        const grid = new THREE.GridHelper(240, 24, 0x333841, 0x1e2228);
        grid.rotation.x = Math.PI / 2;
        v.grid.add(grid);
      }
    }
    v.render();
  }, [snapMm, showGrid]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    clear(v.cage);
    if (stickerBox) {
      v.cage.position.set(-origin[0], -origin[1], -origin[2]);
      v.cage.add(buildStickerCage(stickerBox));
    }
    v.render();
  }, [stickerBox, origin]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    clear(v.content);
    if (!mesh) return v.render();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const nets = parts.some((part) => part.surface);
    const solidMode = parts.length === 0;
    if (!nets) {
      v.content.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial(solidMode
        ? { color: 0x67707d, roughness: 0.68, metalness: 0.08, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }
        : { color: 0x2a2d33, roughness: 0.8, transparent: true, opacity: 0.72, depthWrite: false })));
      v.content.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({
        color: INK, transparent: true, opacity: solidMode ? 0.55 : 0.35,
      })));
    }
    parts.forEach((part, i) => v.content.add(part.surface ? net(part.surface, i, part.id === selected, !!part.folds) : piece(part, part.id === selected)));

    // Keep the model steady under the cursor while a 3D handle drag shifts the combined bounds.
    if (dragging.current) {
      v.content.position.set(origin[0] - dragOrigin.current[0], origin[1] - dragOrigin.current[1], origin[2] - dragOrigin.current[2]);
    } else {
      v.content.position.set(0, 0, 0);
    }

    if (framed.current !== frame) {
      framed.current = frame;
      const box = geometry.boundingBox!;
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const radius = Math.max(15, size.length() / 2);
      // model rotates Z-up to Three.js Y-up: (x, y, z) -> (x, z, -y).
      const dist = solidMode ? 2.55 : 2.2;
      const distZ = solidMode ? 3.15 : 2.8;
      v.controls.target.set(center.x, center.z, -center.y);
      v.camera.position.set(center.x + radius * dist, center.z + radius * 1.25, -center.y + radius * distZ);
      v.camera.near = radius / 50;
      v.camera.far = radius * 50;
      v.camera.updateProjectionMatrix();
      v.controls.update();
    }
    v.render();
  }, [mesh, parts, selected, frame, origin]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    clear(v.ghostBody);
    clear(v.ghostMirrors);

    if (ghost && ghostVisible) {
      const accentColor = accent();
      v.ghostBody.add(buildGhostObject(ghost, { accent: accentColor }));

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
          v.ghostMirrors.add(wrap);
        }
      }
    }

    if (!dragging.current) {
      v.ghostOrigin.position.set(-origin[0], -origin[1], -origin[2]);
      if (parentMatrix) {
        parentMatrix.decompose(v.ghostParent.position, v.ghostParent.quaternion, v.ghostParent.scale);
      } else {
        v.ghostParent.position.set(0, 0, 0);
        v.ghostParent.quaternion.identity();
        v.ghostParent.scale.set(1, 1, 1);
      }
      const at = ghost?.at ?? ZERO;
      const turn = ghost?.turn ?? ZERO;
      v.ghostPivot.position.set(at[0], at[1], at[2]);
      v.ghostPivot.rotation.set(THREE.MathUtils.degToRad(turn[0]), THREE.MathUtils.degToRad(turn[1]), THREE.MathUtils.degToRad(turn[2]), "ZYX");
    }

    if (ghost && gizmo !== "off") {
      v.transform.setMode(gizmo);
      v.transform.setSpace(gizmo === "translate" ? "world" : "local");
      if (v.transform.object !== v.ghostPivot) v.transform.attach(v.ghostPivot);
      v.transformHelper.visible = true;
    } else {
      if (v.transform.object) v.transform.detach();
      v.transformHelper.visible = false;
    }
    v.render();
  }, [ghost, ghostVisible, origin, parentMatrix, gizmo]);

  return (
    <div className="three-host" ref={host}>
      {noGl && <p className="hint">The 3D view needs WebGL, which this browser has turned off.</p>}
    </div>
  );
}

/** Piece coordinates [u, v] in 3D: origin + u * frame.u + v * frame.v. */
function placement({ origin, u, v }: NonNullable<Part["frame"]>) {
  const U = new THREE.Vector3(...u);
  const V = new THREE.Vector3(...v);
  return new THREE.Matrix4().makeBasis(U, V, U.clone().cross(V)).setPosition(...(origin as [number, number, number]));
}

/** One unfolded net or panel on the model: its faces in a shade of its own, its outline (the edges to weld) and a net's folds. */
function net(surface: Float32Array, index: number, on: boolean, folds: boolean) {
  const group = new THREE.Group();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(surface, 3));
  geometry.computeVertexNormals();
  const shade = new THREE.Color().setHSL((index * 0.381) % 1, 0.22, 0.42);
  group.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
    color: on ? accent() : shade, roughness: 0.85, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  })));
  // Edges used once in the net are its outline; edges used twice are folds.
  const key = (i: number) => `${surface[i].toFixed(3)},${surface[i + 1].toFixed(3)},${surface[i + 2].toFixed(3)}`;
  const uses = new Map<string, { n: number; a: number; b: number }>();
  for (let t = 0; t < surface.length; t += 9) for (let e = 0; e < 3; e++) {
    const a = t + e * 3, b = t + ((e + 1) % 3) * 3, k = [key(a), key(b)].sort().join("|");
    const seen = uses.get(k);
    if (seen) seen.n++; else uses.set(k, { n: 1, a, b });
  }
  const lines = (n: number) => [...uses.values()].filter((u) => (n === 1 ? u.n === 1 : u.n > 1)).flatMap(({ a, b }) => [...surface.subarray(a, a + 3), ...surface.subarray(b, b + 3)]);
  for (const [n, opacity] of folds ? [[1, 1], [2, 0.25]] : [[1, 1]]) {
    const edges = new THREE.BufferGeometry();
    edges.setAttribute("position", new THREE.Float32BufferAttribute(lines(n), 3));
    group.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: n === 1 ? (on ? 0xffffff : INK) : INK, transparent: true, opacity })));
  }
  return group;
}

function piece(part: Part, on: boolean) {
  const group = new THREE.Group();
  if (part.frame) group.applyMatrix4(placement(part.frame));
  const [outer, ...holes] = part.polygons.map((ring) => ring.map(([u, v]) => new THREE.Vector2(u, v)));
  if (!outer) return group;
  const shape = new THREE.Shape(outer);
  shape.holes = holes.map((ring) => new THREE.Path(ring));
  group.add(new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({
    color: on ? accent() : INK, transparent: true, opacity: on ? 0.4 : 0.1, side: THREE.DoubleSide, depthWrite: false,
  })));
  const line = new THREE.LineBasicMaterial({ color: on ? accent() : INK, transparent: true, opacity: on ? 1 : 0.75 });
  for (const ring of part.polygons) {
    group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring.map(([u, v]) => new THREE.Vector3(u, v, 0))), line));
  }
  return group;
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

function disposeMaterial(mat: THREE.Material | THREE.Material[] | undefined) {
  if (!mat) return;
  if (Array.isArray(mat)) {
    mat.forEach(disposeMaterial);
    return;
  }
  const textured = mat as THREE.Material & { map?: THREE.Texture | null };
  textured.map?.dispose();
  mat.dispose();
}

function clear(group: THREE.Group) {
  group.traverse((obj) => {
    const item = obj as THREE.Mesh;
    item.geometry?.dispose();
    disposeMaterial(item.material as THREE.Material | THREE.Material[] | undefined);
  });
  group.clear();
}
