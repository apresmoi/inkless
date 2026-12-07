// Shared 3D viewport: hosts the Three.js renderer, camera, and OrbitControls,
// delegating Blueprint part visuals/picking to blueprintScene.ts and Model
// Studio ghosts/gizmos/guides to shapeGizmo.ts. Renders only when state changes.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Mesh, Part, Vec3 } from "inkless";
import type { ModelShape } from "../state/modelTree";
import { disposeGroup } from "./shapeGeometry";
import { applyPartHighlights, attachPartPicker, populateBlueprintContent, type PartVisual } from "./blueprintScene";
import { createShapeGizmo, type GhostTransform, type GizmoMode, type ShapeGizmoController, type SnapMm, type StickerBox } from "./shapeGizmo";

export type { GhostTransform, GizmoMode, SnapMm, StickerBox } from "./shapeGizmo";

/** The theme's accent (CSS --accent), so the 3D view follows the page's colors. */
const accentHex = () => getComputedStyle(document.querySelector(".inkless-console") ?? document.documentElement).getPropertyValue("--accent").trim() || "#34b27f";
const ZERO: Vec3 = [0, 0, 0];

type View = {
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  content: THREE.Group;
  gizmoCtrl: ShapeGizmoController;
  resetHover: () => void;
  render: () => void;
};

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
  const originRef = useRef<Vec3>(origin);
  const ghostRef = useRef<ModelShape | null>(ghost);
  const selectedRef = useRef<string | null>(selected);
  const hoveredRef = useRef<string | null>(hovered);
  const onTransformRef = useRef(onTransform);
  const onHoverPartRef = useRef(onHoverPart);
  const onSelectPartRef = useRef(onSelectPart);
  const snapMmRef = useRef<SnapMm>(snapMm);
  const partVisuals = useRef<PartVisual[]>([]);
  const [noGl, setNoGl] = useState(false);

  originRef.current = origin;
  ghostRef.current = ghost;
  selectedRef.current = selected;
  hoveredRef.current = hovered;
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
    const render = () => renderer.render(scene, camera);

    const gizmoCtrl = createShapeGizmo({
      camera,
      domElement: renderer.domElement,
      content,
      setOrbitEnabled: (enabled) => { controls.enabled = enabled; },
      getOrigin: () => originRef.current,
      getGhost: () => ghostRef.current,
      getSnapMm: () => snapMmRef.current,
      onTransform: (patch, commit) => onTransformRef.current?.(patch, commit),
      render,
    });
    model.add(gizmoCtrl.grid, gizmoCtrl.cage, content, gizmoCtrl.ghostOrigin);
    scene.add(model, gizmoCtrl.transformHelper);
    controls.addEventListener("change", render);

    // Holding Command/Alt/Shift/Ctrl bypasses the 3D handles so dragging anywhere
    // navigates the camera: Cmd or Alt orbits (rotates), Shift or Cmd+Shift pans.
    let camDrag = false;
    const applyCameraMod = (mods: { metaKey: boolean; altKey: boolean; shiftKey: boolean; ctrlKey: boolean }) => {
      if (gizmoCtrl.isDragging()) return;
      const held = mods.metaKey || mods.altKey || mods.shiftKey || mods.ctrlKey;
      gizmoCtrl.setEnabled(!held && !camDrag);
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
    const resetCameraMod = () => {
      camDrag = false;
      gizmoCtrl.setEnabled(true);
      controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      el.style.cursor = "";
    };
    const onPointerDownCapture = (e: PointerEvent) => {
      applyCameraMod(e);
      if (e.metaKey || e.altKey || e.shiftKey || e.ctrlKey) camDrag = true;
    };
    const onPointerUpWin = () => { if (camDrag) resetCameraMod(); };
    const onKeyMod = (e: KeyboardEvent) => applyCameraMod(e);

    const picker = attachPartPicker({
      domElement: renderer.domElement,
      hostElement: el,
      camera,
      getVisuals: () => partVisuals.current,
      isDragging: gizmoCtrl.isDragging,
      isCamDrag: () => camDrag,
      getOnHover: () => onHoverPartRef.current,
      getOnSelect: () => onSelectPartRef.current,
    });

    renderer.domElement.addEventListener("pointerdown", onPointerDownCapture, { capture: true });
    window.addEventListener("pointerup", onPointerUpWin);
    window.addEventListener("keydown", onKeyMod);
    window.addEventListener("keyup", onKeyMod);
    window.addEventListener("blur", resetCameraMod);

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
    view.current = { renderer, camera, controls, content, gizmoCtrl, resetHover: picker.resetHover, render };
    resize();

    return () => {
      observer.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onPointerDownCapture, { capture: true });
      window.removeEventListener("pointerup", onPointerUpWin);
      window.removeEventListener("keydown", onKeyMod);
      window.removeEventListener("keyup", onKeyMod);
      window.removeEventListener("blur", resetCameraMod);
      picker.dispose();
      el.style.cursor = "";
      partVisuals.current = [];
      gizmoCtrl.dispose();
      controls.dispose();
      disposeGroup(content);
      renderer.dispose();
      renderer.domElement.remove();
      view.current = null;
    };
  }, []);

  const showGrid = parts.length === 0 && !!mesh;

  useEffect(() => {
    view.current?.gizmoCtrl.setSnap(snapMm);
  }, [snapMm]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.gizmoCtrl.updateGrid(showGrid, snapMm);
    v.render();
  }, [snapMm, showGrid]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.gizmoCtrl.updateStickerBox(stickerBox, origin);
    v.render();
  }, [stickerBox, origin]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    partVisuals.current = [];
    v.resetHover();
    if (!mesh) {
      disposeGroup(v.content);
      v.render();
      return;
    }
    const { box, radius, solidMode, visuals } = populateBlueprintContent(
      v.content, mesh, parts, selectedRef.current, hoveredRef.current, accentHex(),
    );
    partVisuals.current = visuals;

    // Keep the model steady under the cursor while a 3D handle drag shifts the combined bounds.
    if (v.gizmoCtrl.isDragging()) {
      const start = v.gizmoCtrl.getDragOrigin();
      v.content.position.set(origin[0] - start[0], origin[1] - start[1], origin[2] - start[2]);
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
    applyPartHighlights(partVisuals.current, selected, hovered, accentHex());
    v.render();
  }, [selected, hovered]);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    v.gizmoCtrl.updateGhost({ ghost, ghostVisible, origin, parentMatrix, gizmo, accentColor: new THREE.Color(accentHex()) });
    v.render();
  }, [ghost, ghostVisible, origin, parentMatrix, gizmo]);

  return (
    <div className="three-host" ref={host}>
      {noGl && <p className="hint">The 3D view needs WebGL, which this browser has turned off.</p>}
    </div>
  );
}
