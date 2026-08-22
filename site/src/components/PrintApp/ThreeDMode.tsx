import { useEffect, useMemo, useRef } from "react";
import { GlyphMesh, GlyphOrthographicCamera, GlyphScene } from "@glyphcss/react";
import { resolveGeometry } from "@glyphcss/core";
import type { GlyphGeometryName, Polygon } from "@glyphcss/core";
import { useDockGui } from "../Dock/slots";
import { useFolder, useOption, useSlider } from "../Dock/primitives";
import { GLYPH_RAMP_OPTIONS, RENDER_MODE_OPTIONS, type PmRenderMode } from "./stageShared";

export const THREE_D_SHAPES: { readonly id: GlyphGeometryName; readonly label: string }[] = [
  { id: "cube", label: "Cube" },
  { id: "sphere", label: "Sphere" },
  { id: "icosahedron", label: "Icosahedron" },
  { id: "dodecahedron", label: "Dodecahedron" },
  { id: "octahedron", label: "Octahedron" },
  { id: "cylinder", label: "Cylinder" },
  { id: "cone", label: "Cone" },
  { id: "torus", label: "Torus" },
  { id: "tetrahedron", label: "Tetrahedron" },
  { id: "pyramid", label: "Pyramid" },
];

export interface ThreeDState {
  readonly shape: GlyphGeometryName;
  readonly rotX: number;
  readonly rotY: number;
  readonly zoom: number;
  readonly renderMode: PmRenderMode;
  readonly glyphPalette: string;
}

export function ThreeDRail({ shape, onShape }: { readonly shape: GlyphGeometryName; readonly onShape: (id: GlyphGeometryName) => void }) {
  return (
    <div className="pm-shape-list">
      {THREE_D_SHAPES.map((s) => (
        <button
          key={s.id}
          type="button"
          className={`sidebar-item${shape === s.id ? " active" : ""}`}
          onClick={() => onShape(s.id)}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}

export interface ThreeDStageProps extends ThreeDState {
  readonly onRotX: (v: number) => void;
  readonly onRotY: (v: number) => void;
  readonly onZoom: (v: number) => void;
  readonly containerRef: (el: HTMLDivElement | null) => void;
}

// Fits the shape's bounding SPHERE (not its current on-screen footprint, so
// this stays valid at any rotX/rotY) into the live-stage box — computed once
// per shape (see the effect below), then left alone: the Zoom slider/wheel
// take over as the single source of truth afterward, exactly like rotX/rotY.
function fitZoomForBoundingSphere(polygons: Polygon[], stageW: number, stageH: number): number {
  if (!polygons.length || stageW <= 0 || stageH <= 0) return 60;
  let radius = 0;
  for (const p of polygons) for (const v of p.vertices) {
    const d = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (d > radius) radius = d;
  }
  const diameter = Math.max(0.5, radius * 2);
  const avail = Math.min(stageW, stageH) * 0.62;
  return Math.max(10, Math.min(180, avail / diameter));
}

// Camera orbits (mesh stays put) — "Mirror how GalleryWorkbench does camera
// control" (Step 4): drag deltas feed rotX/rotY, which are the SAME state
// the Dock's Rot X/Rot Y sliders bind to, so drag and slider never fight
// over two sources of truth the way a GlyphOrbitControls-driven camera
// (mutated outside React state) would.
export function ThreeDStage({ shape, rotX, onRotX, rotY, onRotY, zoom, onZoom, renderMode, glyphPalette, containerRef }: ThreeDStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const lastPtr = useRef({ x: 0, y: 0 });
  const polygons = useMemo(() => resolveGeometry(shape, { size: 1 }), [shape]);

  // Auto-fit zoom to the new shape's bounding sphere — mirrors WordArtStage's
  // fitWordArtZoom, but only on SHAPE change (not every render): unlike
  // word-art text, this page's Zoom is a persistent, user-adjustable Dock
  // slider (Step 4), so it must not be silently overwritten on every mesh
  // swap or camera drag, only re-anchored when the shape itself changes.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    onZoom(fitZoomForBoundingSphere(polygons, rect.width, rect.height));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);

  const setRefs = (el: HTMLDivElement | null) => {
    stageRef.current = el;
    containerRef(el);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    draggingRef.current = true;
    lastPtr.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    const dx = e.clientX - lastPtr.current.x;
    const dy = e.clientY - lastPtr.current.y;
    lastPtr.current = { x: e.clientX, y: e.clientY };
    onRotY(rotY + dx * 0.4);
    onRotX(Math.max(-89, Math.min(89, rotX - dy * 0.4)));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    draggingRef.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const onWheel = (e: React.WheelEvent) => {
    const factor = Math.pow(0.95, e.deltaY * 0.02);
    onZoom(Math.max(10, Math.min(180, zoom * factor)));
  };

  return (
    <div
      className="pm-live-stage"
      ref={setRefs}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
      style={{ cursor: "grab", touchAction: "none" }}
    >
      <GlyphOrthographicCamera rotX={rotX} rotY={rotY} zoom={zoom}>
        <GlyphScene
          autoSize
          mode={renderMode}
          glyphPalette={glyphPalette}
          style={{ width: "100%", height: "100%" }}
          directionalLight={{ direction: [0.5, 0.75, 0.5], intensity: 1 }}
          ambientLight={{ intensity: 0.45 }}
        >
          <GlyphMesh polygons={polygons} />
        </GlyphScene>
      </GlyphOrthographicCamera>
    </div>
  );
}

export function ThreeDDockFolder({ rotX, onRotX, rotY, onRotY, zoom, onZoom, renderMode, onRenderMode, glyphPalette, onGlyphPalette }: ThreeDState & {
  readonly onRotX: (v: number) => void;
  readonly onRotY: (v: number) => void;
  readonly onZoom: (v: number) => void;
  readonly onRenderMode: (v: PmRenderMode) => void;
  readonly onGlyphPalette: (v: string) => void;
}): null {
  const gui = useDockGui();
  const folder = useFolder(gui, "View");
  useSlider(folder, "Rot X", { min: -89, max: 89, step: 1 }, rotX, onRotX);
  useSlider(folder, "Rot Y", { min: -180, max: 180, step: 1 }, rotY, onRotY);
  useSlider(folder, "Zoom", { min: 10, max: 180, step: 1 }, zoom, onZoom);
  useOption(folder, "Render", RENDER_MODE_OPTIONS, renderMode, onRenderMode);
  useOption(folder, "Glyph Ramp", GLYPH_RAMP_OPTIONS, glyphPalette, onGlyphPalette);
  return null;
}
