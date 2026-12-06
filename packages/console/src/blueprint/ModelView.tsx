// The 3D view: the model and every flat piece where it sits, the selected one
// in the accent color. Unfolded nets cover the simplified model, each in its own shade,
// with the edges to weld drawn bright. Drag to orbit, wheel to zoom. Renders
// only when something changes.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Mesh, Part } from "inkless";

/** The theme's accent (CSS --accent), so the 3D view follows the page's colors. */
const accent = () => new THREE.Color(getComputedStyle(document.querySelector(".inkless-console") ?? document.documentElement).getPropertyValue("--accent").trim() || "#34b27f");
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
    const nets = parts.some((part) => part.surface);
    if (!nets) {
      v.model.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: 0x2a2d33, roughness: 0.8, transparent: true, opacity: 0.72, depthWrite: false,
      })));
      v.model.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.35 })));
    }
    parts.forEach((part, i) => v.model.add(part.surface ? net(part.surface, i, part.id === selected) : piece(part, part.id === selected)));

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

/** Piece coordinates [u, v] in 3D: origin + u * frame.u + v * frame.v. */
function placement({ origin, u, v }: NonNullable<Part["frame"]>) {
  const U = new THREE.Vector3(...u);
  const V = new THREE.Vector3(...v);
  return new THREE.Matrix4().makeBasis(U, V, U.clone().cross(V)).setPosition(...(origin as [number, number, number]));
}

/** One unfolded net on the model: its faces in a shade of its own, and its outline (the edges to weld). */
function net(surface: Float32Array, index: number, on: boolean) {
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
  for (const [n, opacity] of [[1, 1], [2, 0.25]]) {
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

function clear(group: THREE.Group) {
  group.traverse((obj) => {
    const item = obj as THREE.Mesh;
    item.geometry?.dispose();
    (item.material as THREE.Material | undefined)?.dispose?.();
  });
  group.clear();
}
