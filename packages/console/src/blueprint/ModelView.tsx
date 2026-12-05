// The 3D view: the model and every flat piece where it sits, the selected one
// in orange. Drag to orbit, wheel to zoom. Renders only when something changes.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Mesh, Part } from "inkless";

const ACCENT = 0xff5a1f;
const INK = 0xeceae4;

type View = { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; model: THREE.Group; render: () => void };

/**
 * mesh and parts share the blueprint frame: millimetres, Z up. `frame` changes
 * when the camera should aim again (a new model or height).
 */
export function ModelView({ mesh, parts, selected, frame }: { mesh: Mesh | null; parts: Part[]; selected: string | null; frame: string }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<View | null>(null);
  const framed = useRef("");
  const [noGl, setNoGl] = useState(false);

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
    scene.add(model);
    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);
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
    view.current = { renderer, scene, camera, controls, model, render };
    resize();
    return () => {
      observer.disconnect();
      controls.dispose();
      clear(model);
      renderer.dispose();
      renderer.domElement.remove();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    clear(v.model);
    if (!mesh) return v.render();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    v.model.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
      color: 0x2a2d33, roughness: 0.8, transparent: true, opacity: 0.72, depthWrite: false,
    })));
    v.model.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.35 })));
    for (const part of parts) v.model.add(piece(part, part.id === selected));

    if (framed.current !== frame) {
      framed.current = frame;
      const size = geometry.boundingBox!.getSize(new THREE.Vector3());
      const radius = size.length() / 2;
      v.controls.target.set(0, size.z / 2, 0);
      v.camera.position.set(radius * 2.2, size.z / 2 + radius * 1.1, radius * 2.8);
      v.camera.near = radius / 50;
      v.camera.far = radius * 50;
      v.camera.updateProjectionMatrix();
      v.controls.update();
    }
    v.render();
  }, [mesh, parts, selected, frame]);

  return (
    <div className="three-host" ref={host}>
      {noGl && <p className="hint">The 3D view needs WebGL, which this browser has turned off.</p>}
    </div>
  );
}

/** Piece coordinates [u, v] in 3D: x pieces at (offset, u, v), y at (u, offset, v), z at (u, v, offset). */
function placement(part: Part) {
  const { axis, offsetMm } = part.plane;
  const m = new THREE.Matrix4();
  const X = new THREE.Vector3(1, 0, 0);
  const Y = new THREE.Vector3(0, 1, 0);
  const Z = new THREE.Vector3(0, 0, 1);
  if (axis === "x") m.makeBasis(Y, Z, X).setPosition(offsetMm, 0, 0);
  else if (axis === "y") m.makeBasis(X, Z, Y).setPosition(0, offsetMm, 0);
  else m.setPosition(0, 0, offsetMm);
  return m;
}

function piece(part: Part, on: boolean) {
  const group = new THREE.Group();
  group.applyMatrix4(placement(part));
  const [outer, ...holes] = part.polygons.map((ring) => ring.map(([u, v]) => new THREE.Vector2(u, v)));
  if (!outer) return group;
  const shape = new THREE.Shape(outer);
  shape.holes = holes.map((ring) => new THREE.Path(ring));
  group.add(new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({
    color: on ? ACCENT : INK, transparent: true, opacity: on ? 0.4 : 0.1, side: THREE.DoubleSide, depthWrite: false,
  })));
  const line = new THREE.LineBasicMaterial({ color: on ? ACCENT : INK, transparent: true, opacity: on ? 1 : 0.75 });
  for (const ring of part.polygons) {
    group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring.map(([u, v]) => new THREE.Vector3(u, v, 0))), line));
  }
  return group;
}

function clear(group: THREE.Group) {
  group.traverse((obj) => {
    const item = obj as THREE.Mesh;
    item.geometry?.dispose();
    (item.material as THREE.Material | undefined)?.dispose?.();
  });
  group.clear();
}
