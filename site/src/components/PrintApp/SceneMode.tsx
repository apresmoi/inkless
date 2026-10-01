import { useEffect, useMemo, useRef, useState } from "react";
import { GlyphMesh, GlyphOrthographicCamera, GlyphScene } from "@glyphcss/react";
import type { FontEntry, WarpShape } from "@glyphcss/fonts";
import type { GlyphGeometryName, Vec3 } from "@glyphcss/core";
import type { SceneObject, ScenePrimitiveObject, SceneState, SceneTransform, SceneWordArtObject, SceneWordArtProfile } from "../../lib/scene";
import { sceneObjectPolygons, scenePolygons } from "../../lib/scene";
import { useDockGui } from "../Dock/slots";
import { useFolder, useOption, useSlider } from "../Dock/primitives";
import { THREE_D_SHAPES } from "./ThreeDMode";
import { GLYPH_RAMP_OPTIONS, RENDER_MODE_OPTIONS, type PmRenderMode } from "./stageShared";

const SHAPE_OPTIONS = Object.fromEntries(THREE_D_SHAPES.map((shape) => [shape.label, shape.id])) as Record<string, GlyphGeometryName>;
const PROFILE_OPTIONS: Record<string, SceneWordArtProfile> = {
  "Flat (slab)": "flat",
  Bevel: "bevel",
  Round: "round",
};
const WARP_OPTIONS: Record<string, WarpShape> = {
  None: "none",
  "Arch up": "arch",
  "Arch down": "archDown",
  "Arc (circle)": "arc",
  Wave: "wave",
  Bulge: "bulge",
  "Cone (taper)": "cone",
  "Slant up": "slantUp",
  "Slant down": "slantDown",
};

export interface SceneCameraState {
  readonly rotX: number;
  readonly rotY: number;
  readonly zoom: number;
}

export interface SceneStageProps extends SceneCameraState {
  readonly scene: SceneState;
  readonly renderMode: PmRenderMode;
  readonly glyphPalette: string;
  readonly onZoom?: (zoom: number) => void;
  readonly containerRef: (element: HTMLDivElement | null) => void;
  /** Lets the print pipeline clear a previous frame while every object is unresolved. */
  readonly onRenderableChange?: (renderable: boolean) => void;
}

/** One glyphcss scene, one camera, and one real GlyphMesh per composed object. */
export function SceneStage({
  scene,
  rotX,
  rotY,
  zoom,
  renderMode,
  glyphPalette,
  onZoom,
  containerRef,
  onRenderableChange,
}: SceneStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const meshes = useMemo(() => scene.objects.map((object) => ({
    object,
    polygons: sceneObjectPolygons(object),
  })), [scene.objects]);
  const flattened = useMemo(() => scenePolygons({ objects: scene.objects, selectedId: null }), [scene.objects]);
  const renderable = meshes.some((mesh) => mesh.polygons.length > 0);

  useEffect(() => {
    onRenderableChange?.(renderable);
  }, [onRenderableChange, renderable]);

  useEffect(() => {
    const element = stageRef.current;
    if (!element || !renderable || !onZoom) return;
    const rect = element.getBoundingClientRect();
    let radius = 0;
    for (const polygon of flattened) for (const [x, y, z] of polygon.vertices) {
      radius = Math.max(radius, Math.hypot(x, y, z));
    }
    if (rect.width > 0 && rect.height > 0) {
      const available = Math.min(rect.width, rect.height) * 0.7;
      onZoom(Math.max(0.2, Math.min(12, available / Math.max(1, radius * 2))));
    }
  }, [flattened, onZoom, renderable]);

  const setRefs = (element: HTMLDivElement | null) => {
    stageRef.current = element;
    containerRef(element);
  };

  return (
    <div className="pm-engine" ref={setRefs} aria-hidden="true" data-scene-renderable={renderable ? "true" : "false"}>
      <GlyphOrthographicCamera rotX={rotX} rotY={rotY} zoom={zoom}>
        <GlyphScene
          autoSize
          mode={renderMode}
          glyphPalette={glyphPalette}
          useColors={false}
          colorEncoding="spans"
          style={{ width: "100%", height: "100%" }}
          directionalLight={{ direction: [0.5, 0.75, 0.5], intensity: 1 }}
          ambientLight={{ intensity: 0.45 }}
        >
          {meshes.map(({ object, polygons }) => polygons.length > 0 && (
            <GlyphMesh
              key={object.id}
              id={object.id}
              polygons={polygons}
              position={object.transform.position as Vec3}
              rotation={object.transform.rotation as Vec3}
              scale={object.transform.scale as Vec3}
            />
          ))}
        </GlyphScene>
      </GlyphOrthographicCamera>
    </div>
  );
}

function SceneObjectFields({ object, catalog, onPrimitive, onWordArt, onFontFamily }: {
  readonly object: SceneObject;
  readonly catalog: readonly FontEntry[];
  readonly onPrimitive: (id: string, geometry: GlyphGeometryName) => void;
  readonly onWordArt: (id: string, patch: Partial<SceneWordArtObject["wordArt"]>) => void;
  readonly onFontFamily: (id: string, family: string) => void;
}) {
  const fontFamily = object.kind === "wordart" ? object.wordArt.font.entry.family : "";
  const [family, setFamily] = useState(fontFamily);
  useEffect(() => setFamily(fontFamily), [object.id, fontFamily]);

  if (object.kind === "primitive") {
    return (
      <label className="pm-field">
        <span>Primitive</span>
        <select className="pm-input" value={object.geometry} onChange={(event) => onPrimitive(object.id, event.target.value as GlyphGeometryName)}>
          {THREE_D_SHAPES.map((shape) => <option key={shape.id} value={shape.id}>{shape.label}</option>)}
        </select>
      </label>
    );
  }
  if (object.kind === "model") {
    return <p className={`pm-scene-status${object.status === "error" ? " is-error" : ""}`}>{object.error ?? object.status}</p>;
  }
  const commitFamily = () => onFontFamily(object.id, family);
  return (
    <>
      <label className="pm-field">
        <span>Text</span>
        <textarea className="pm-textarea" rows={3} value={object.wordArt.text} onChange={(event) => onWordArt(object.id, { text: event.target.value })} spellCheck={false} />
      </label>
      <label className="pm-field">
        <span>Google font</span>
        <input
          className="pm-input"
          list="pm-scene-font-catalog"
          value={family}
          onChange={(event) => setFamily(event.target.value)}
          onBlur={commitFamily}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitFamily(); } }}
        />
        <datalist id="pm-scene-font-catalog">
          {catalog.slice(0, 300).map((font) => <option key={font.id} value={font.family} />)}
        </datalist>
      </label>
      {object.fontStatus !== "ready" && (
        <p className={`pm-scene-status${object.fontStatus === "error" ? " is-error" : ""}`}>{object.fontError ?? object.fontStatus}</p>
      )}
    </>
  );
}

export function SceneRail({ scene, catalog, onAddPrimitive, onAddWordArt, onAddModel, onSelect, onRemove, onPrimitive, onWordArt, onFontFamily }: {
  readonly scene: SceneState;
  readonly catalog: readonly FontEntry[];
  readonly onAddPrimitive: () => void;
  readonly onAddWordArt: () => void;
  readonly onAddModel: (files: readonly File[]) => void;
  readonly onSelect: (id: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onPrimitive: (id: string, geometry: GlyphGeometryName) => void;
  readonly onWordArt: (id: string, patch: Partial<SceneWordArtObject["wordArt"]>) => void;
  readonly onFontFamily: (id: string, family: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const selected = scene.objects.find((object) => object.id === scene.selectedId) ?? null;
  return (
    <div className="pm-field-group">
      <div className="pm-scene-add" role="group" aria-label="Add scene object">
        <button type="button" onClick={onAddPrimitive}>+ shape</button>
        <button type="button" onClick={onAddWordArt}>+ text</button>
        <button type="button" onClick={() => fileRef.current?.click()}>+ model</button>
        <input
          ref={fileRef}
          type="file"
          hidden
          multiple
          accept=".obj,.glb,.gltf,.stl,.bin"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            if (files.length) onAddModel(files);
            event.target.value = "";
          }}
        />
      </div>
      <p className="pm-rail-section-label">Objects</p>
      <div className="pm-scene-objects">
        {scene.objects.map((object) => (
          <div key={object.id} className={`pm-scene-object${scene.selectedId === object.id ? " is-selected" : ""}`}>
            <button type="button" className="pm-scene-object__select" aria-pressed={scene.selectedId === object.id} onClick={() => onSelect(object.id)}>
              <span>{object.name}</span><small>{object.kind === "wordart" ? "text" : object.kind}</small>
            </button>
            <button type="button" className="pm-scene-object__remove" aria-label={`Delete ${object.name}`} onClick={() => onRemove(object.id)}>×</button>
          </div>
        ))}
        {!scene.objects.length && <p className="pm-hint">Add a shape, model, or text object.</p>}
      </div>
      {selected && (
        <>
          <p className="pm-rail-section-label">Selected</p>
          <SceneObjectFields object={selected} catalog={catalog} onPrimitive={onPrimitive} onWordArt={onWordArt} onFontFamily={onFontFamily} />
        </>
      )}
    </div>
  );
}

function updateAxis(vector: Vec3, axis: number, value: number): Vec3 {
  const next: Vec3 = [...vector];
  next[axis] = value;
  return next;
}

function SceneTransformFolder({ object, onTransform }: {
  readonly object: SceneObject;
  readonly onTransform: (patch: Partial<SceneTransform>) => void;
}): null {
  const gui = useDockGui();
  const position = useFolder(gui, "Position");
  useSlider(position, "X", { min: -300, max: 300, step: 1 }, object.transform.position[0], (value) => onTransform({ position: updateAxis(object.transform.position, 0, value) }));
  useSlider(position, "Y", { min: -300, max: 300, step: 1 }, object.transform.position[1], (value) => onTransform({ position: updateAxis(object.transform.position, 1, value) }));
  useSlider(position, "Z", { min: -300, max: 300, step: 1 }, object.transform.position[2], (value) => onTransform({ position: updateAxis(object.transform.position, 2, value) }));
  const rotation = useFolder(gui, "Rotation");
  useSlider(rotation, "X", { min: -180, max: 180, step: 1 }, object.transform.rotation[0], (value) => onTransform({ rotation: updateAxis(object.transform.rotation, 0, value) }));
  useSlider(rotation, "Y", { min: -180, max: 180, step: 1 }, object.transform.rotation[1], (value) => onTransform({ rotation: updateAxis(object.transform.rotation, 1, value) }));
  useSlider(rotation, "Z", { min: -180, max: 180, step: 1 }, object.transform.rotation[2], (value) => onTransform({ rotation: updateAxis(object.transform.rotation, 2, value) }));
  const scale = useFolder(gui, "Scale");
  useSlider(scale, "X", { min: 0.1, max: 5, step: 0.05 }, object.transform.scale[0], (value) => onTransform({ scale: updateAxis(object.transform.scale, 0, value) }));
  useSlider(scale, "Y", { min: 0.1, max: 5, step: 0.05 }, object.transform.scale[1], (value) => onTransform({ scale: updateAxis(object.transform.scale, 1, value) }));
  useSlider(scale, "Z", { min: 0.1, max: 5, step: 0.05 }, object.transform.scale[2], (value) => onTransform({ scale: updateAxis(object.transform.scale, 2, value) }));
  return null;
}

function ScenePrimitiveFolder({ object, onPrimitive }: {
  readonly object: Extract<SceneObject, { kind: "primitive" }>;
  readonly onPrimitive: (patch: Partial<ScenePrimitiveObject>) => void;
}): null {
  const gui = useDockGui();
  const folder = useFolder(gui, "Shape");
  useOption(folder, "Primitive", SHAPE_OPTIONS, object.geometry, (geometry) => onPrimitive({ geometry }));
  useSlider(folder, "Size", { min: 10, max: 180, step: 1 }, object.size, (size) => onPrimitive({ size }));
  return null;
}

function SceneWordArtFolder({ object, onWordArt }: {
  readonly object: SceneWordArtObject;
  readonly onWordArt: (patch: Partial<SceneWordArtObject["wordArt"]>) => void;
}): null {
  const gui = useDockGui();
  const folder = useFolder(gui, "Text style");
  useSlider(folder, "Size", { min: 16, max: 180, step: 1 }, object.wordArt.size, (size) => onWordArt({ size }));
  useSlider(folder, "Depth", { min: 0, max: 80, step: 1 }, object.wordArt.depth, (depth) => onWordArt({ depth }));
  useSlider(folder, "Spacing", { min: -0.2, max: 1, step: 0.02 }, object.wordArt.letterSpacing, (letterSpacing) => onWordArt({ letterSpacing }));
  useOption(folder, "Profile", PROFILE_OPTIONS, object.wordArt.profile, (profile) => onWordArt({ profile }));
  useOption(folder, "Warp", WARP_OPTIONS, object.wordArt.warpShape, (warpShape) => onWordArt({ warpShape }));
  useSlider(folder, "Bend", { min: 0, max: 1, step: 0.02 }, object.wordArt.warpAmount, (warpAmount) => onWordArt({ warpAmount }));
  return null;
}

export function SceneDockFolder({ scene, rotX, onRotX, rotY, onRotY, zoom, onZoom, renderMode, onRenderMode, glyphPalette, onGlyphPalette, onTransform, onPrimitive, onWordArt }: SceneCameraState & {
  readonly scene: SceneState;
  readonly onRotX: (value: number) => void;
  readonly onRotY: (value: number) => void;
  readonly onZoom: (value: number) => void;
  readonly renderMode: PmRenderMode;
  readonly onRenderMode: (value: PmRenderMode) => void;
  readonly glyphPalette: string;
  readonly onGlyphPalette: (value: string) => void;
  readonly onTransform: (id: string, patch: Partial<SceneTransform>) => void;
  readonly onPrimitive: (id: string, patch: Partial<ScenePrimitiveObject>) => void;
  readonly onWordArt: (id: string, patch: Partial<SceneWordArtObject["wordArt"]>) => void;
}) {
  const gui = useDockGui();
  const view = useFolder(gui, "Scene view");
  useSlider(view, "Rot X", { min: -89, max: 89, step: 1 }, rotX, onRotX);
  useSlider(view, "Rot Y", { min: -180, max: 180, step: 1 }, rotY, onRotY);
  useSlider(view, "Zoom", { min: 0.2, max: 12, step: 0.1 }, zoom, onZoom);
  useOption(view, "Render", RENDER_MODE_OPTIONS, renderMode, onRenderMode);
  useOption(view, "Glyph Ramp", GLYPH_RAMP_OPTIONS, glyphPalette, onGlyphPalette);
  const selected = scene.objects.find((object) => object.id === scene.selectedId) ?? null;
  return (
    <>
      {selected && <SceneTransformFolder object={selected} onTransform={(patch) => onTransform(selected.id, patch)} />}
      {selected?.kind === "primitive" && <ScenePrimitiveFolder object={selected} onPrimitive={(patch) => onPrimitive(selected.id, patch)} />}
      {selected?.kind === "wordart" && <SceneWordArtFolder object={selected} onWordArt={(patch) => onWordArt(selected.id, patch)} />}
    </>
  );
}
