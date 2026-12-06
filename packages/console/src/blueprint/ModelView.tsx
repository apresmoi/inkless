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
const accentHex = () => getComputedStyle(document.querySelector(".inkless-console") ?? document.documentElement).getPropertyValue("--accent").trim() || "#34b27f";
const accent = () => new THREE.Color(accentHex());
const INK = 0xeceae4;
const ZERO: Vec3 = [0, 0, 0];

type BadgeState = "idle" | "active" | "dim";
type PartVisual = {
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
  mesh, parts = [], selected = null, hovered = null, onHoverPart, onSelectPart, frame,
  ghost = null, ghostVisible = true, origin = ZERO, parentMatrix = null, gizmo = "off", onTransform,
  snapMm = 1, stickerBox = null,
}: {
  mesh: Mesh | null;
  parts?: Part[];
  selected?: string | null;
  hovered?: string | null;
  onHoverPart?: (id: string | null) => void;
  onSelectPart?: (id: string | null) => void;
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
  const onHoverPartRef = useRef(onHoverPart);
  const onSelectPartRef = useRef(onSelectPart);
  const snapMmRef = useRef<SnapMm>(snapMm);
  const lastPatch = useRef<GhostTransform | null>(null);
  const partVisuals = useRef<PartVisual[]>([]);
  const lastPickHover = useRef<string | null>(null);
  const [noGl, setNoGl] = useState(false);

  originRef.current = origin;
  ghostRef.current = ghost;
  onTransformRef.current = onTransform;
  onHoverPartRef.current = onHoverPart;
  onSelectPartRef.current = onSelectPart;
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

    // Raycast hover and click onto Blueprint pieces so 3D faces and stickers highlight together.
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let downAt: { x: number; y: number } | null = null;
    const pickPartAt = (e: PointerEvent): string | null => {
      const visuals = partVisuals.current;
      if (!visuals.length) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      pointerNdc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(visuals.map((v) => v.mesh), false);
      const hit = hits[0]?.object?.userData?.partId;
      return typeof hit === "string" ? hit : null;
    };
    const onPartPointerMove = (e: PointerEvent) => {
      if (!onHoverPartRef.current || dragging.current || camDrag || e.buttons !== 0 || !partVisuals.current.length) return;
      const hit = pickPartAt(e);
      if (hit !== lastPickHover.current) {
        lastPickHover.current = hit;
        onHoverPartRef.current(hit);
      }
      if (!e.metaKey && !e.altKey && !e.shiftKey && !e.ctrlKey) el.style.cursor = hit ? "pointer" : "";
    };
    const onPartPointerLeave = () => {
      if (lastPickHover.current !== null) {
        lastPickHover.current = null;
        onHoverPartRef.current?.(null);
      }
      if (!camDrag) el.style.cursor = "";
    };
    const onPartPointerDown = (e: PointerEvent) => {
      if (e.button === 0 && partVisuals.current.length && onSelectPartRef.current) downAt = { x: e.clientX, y: e.clientY };
    };
    const onPartPointerUp = (e: PointerEvent) => {
      if (!downAt) return;
      const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
      downAt = null;
      if (moved > 5 || e.metaKey || e.altKey || e.shiftKey || e.ctrlKey) return;
      onSelectPartRef.current?.(pickPartAt(e));
    };

    renderer.domElement.addEventListener("pointerdown", onPointerDownCapture, { capture: true });
    renderer.domElement.addEventListener("pointermove", onPartPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPartPointerLeave);
    renderer.domElement.addEventListener("pointerdown", onPartPointerDown);
    renderer.domElement.addEventListener("pointerup", onPartPointerUp);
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
      renderer.domElement.removeEventListener("pointermove", onPartPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPartPointerLeave);
      renderer.domElement.removeEventListener("pointerdown", onPartPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPartPointerUp);
      window.removeEventListener("pointerup", onPointerUpWin);
      window.removeEventListener("keydown", onKeyMod);
      window.removeEventListener("keyup", onKeyMod);
      window.removeEventListener("blur", onBlur);
      el.style.cursor = "";
      partVisuals.current = [];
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
    partVisuals.current = [];
    lastPickHover.current = null;
    if (!mesh) return v.render();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    const radius = Math.max(15, box.getSize(new THREE.Vector3()).length() / 2);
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
    const visuals: PartVisual[] = [];
    parts.forEach((part, i) => {
      const built = part.surface ? net(part, i, radius) : piece(part, radius);
      if (built) {
        v.content.add(built.group);
        visuals.push(built.visual);
      }
    });
    partVisuals.current = visuals;
    applyPartHighlights(visuals, selected, hovered);

    // Keep the model steady under the cursor while a 3D handle drag shifts the combined bounds.
    if (dragging.current) {
      v.content.position.set(origin[0] - dragOrigin.current[0], origin[1] - dragOrigin.current[1], origin[2] - dragOrigin.current[2]);
    } else {
      v.content.position.set(0, 0, 0);
    }

    if (framed.current !== frame) {
      framed.current = frame;
      const center = box.getCenter(new THREE.Vector3());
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
  }, [mesh, parts, frame, origin]);

  // Fast in-place highlight update on hover or selection (no geometry rebuild).
  useEffect(() => {
    const v = view.current;
    if (!v || !partVisuals.current.length) return;
    applyPartHighlights(partVisuals.current, selected, hovered);
    v.render();
  }, [selected, hovered]);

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

/** One unfolded net or panel on the model: its faces in a shade of its own, its outline (the edges to weld), a net's folds, and a 3D face badge. */
function net(part: Part, index: number, radius: number): { group: THREE.Group; visual: PartVisual } {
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
  const badgeInfo = anchor ? makePartBadge(part.id, radius) : null;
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

function piece(part: Part, radius: number): { group: THREE.Group; visual: PartVisual } | null {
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
  const badgeInfo = makePartBadge(part.id, radius);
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

/** Update every Blueprint piece's fill, outline, and 3D badge in place for hover/selection. */
function applyPartHighlights(visuals: PartVisual[], selected: string | null, hovered: string | null) {
  const focus = hovered ?? selected;
  const accentColor = accent();
  const hoverColor = accentColor.clone().lerp(new THREE.Color(0xffffff), 0.16);
  const accentCss = accentHex();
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

function makePartBadge(text: string, radius: number): { sprite: THREE.Sprite; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; scale: [number, number] } | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.font = "700 24px ui-monospace, SFMono-Regular, Menlo, monospace";
  const height = 38;
  const width = Math.max(46, Math.ceil(ctx.measureText(text).width) + 22);
  canvas.width = width;
  canvas.height = height;
  drawPartBadge(canvas, text, false, accentHex());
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
