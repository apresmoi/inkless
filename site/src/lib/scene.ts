import {
  parseGltf,
  parseObj,
  parseStl,
  recenterPolygons,
  resolveGeometry,
  rotateVec3,
  type GlyphGeometryName,
  type ParseResult,
  type Polygon,
  type Vec3,
} from "@glyphcss/core";
import {
  composeText,
  loadGoogleFont,
  type CubicBezier,
  type FontEntry,
  type FontStyle,
  type ParsedFont,
  type Profile,
  type WarpShape,
} from "@glyphcss/fonts";

export type SceneLoadStatus = "idle" | "loading" | "ready" | "error";
export type SceneModelFormat = "obj" | "glb" | "gltf" | "stl";
export type SceneWordArtProfile = "flat" | "bevel" | "round" | "custom";

export interface SceneTransform {
  readonly position: Vec3;
  readonly rotation: Vec3;
  readonly scale: Vec3;
}

interface SceneObjectBase {
  readonly id: string;
  readonly name: string;
  readonly transform: SceneTransform;
}

export interface ScenePrimitiveObject extends SceneObjectBase {
  readonly kind: "primitive";
  readonly geometry: GlyphGeometryName;
  readonly size: number;
  readonly color: string;
}

export interface SceneFontSpec {
  readonly entry: FontEntry;
  readonly weight: number;
  readonly style: FontStyle;
}

export interface SceneWordArtSpec {
  readonly text: string;
  readonly font: SceneFontSpec;
  readonly size: number;
  readonly depth: number;
  readonly profile: SceneWordArtProfile;
  readonly roundConvex: boolean;
  readonly profileSegments: number;
  readonly customCurve: CubicBezier;
  readonly letterSpacing: number;
  readonly lineHeight: number;
  readonly align: "left" | "center" | "right";
  readonly warpShape: WarpShape;
  readonly warpAmount: number;
  readonly frontColor: string;
  readonly sideColor: string;
  readonly backColor: string;
}

export interface SceneWordArtObject extends SceneObjectBase {
  readonly kind: "wordart";
  readonly wordArt: SceneWordArtSpec;
  readonly parsedFont: ParsedFont | null;
  readonly fontStatus: SceneLoadStatus;
  readonly fontError: string | null;
  readonly fontLoadToken: number;
}

export interface SceneModelObject extends SceneObjectBase {
  readonly kind: "model";
  readonly filename: string;
  readonly format: SceneModelFormat;
  readonly polygons: Polygon[];
  readonly status: SceneLoadStatus;
  readonly error: string | null;
  readonly loadToken: number;
}

export type SceneObject = ScenePrimitiveObject | SceneWordArtObject | SceneModelObject;

export interface SceneState {
  readonly objects: readonly SceneObject[];
  readonly selectedId: string | null;
}

export type SceneAction =
  | { readonly type: "add"; readonly object: SceneObject }
  | { readonly type: "remove"; readonly id: string }
  | { readonly type: "select"; readonly id: string | null }
  | { readonly type: "transform"; readonly id: string; readonly patch: Partial<SceneTransform> }
  | { readonly type: "primitive"; readonly id: string; readonly patch: Partial<Pick<ScenePrimitiveObject, "geometry" | "size" | "color" | "name">> }
  | { readonly type: "wordart"; readonly id: string; readonly patch: Partial<SceneWordArtSpec> }
  | { readonly type: "model-load-start"; readonly id: string; readonly token: number; readonly filename: string; readonly format: SceneModelFormat }
  | { readonly type: "model-load-success"; readonly id: string; readonly token: number; readonly polygons: Polygon[] }
  | { readonly type: "model-load-failure"; readonly id: string; readonly token: number; readonly error: string }
  | { readonly type: "font-load-start"; readonly id: string; readonly token: number; readonly font: SceneFontSpec }
  | { readonly type: "font-load-success"; readonly id: string; readonly token: number; readonly font: ParsedFont }
  | { readonly type: "font-load-failure"; readonly id: string; readonly token: number; readonly error: string };

export const DEFAULT_SCENE_TRANSFORM: SceneTransform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  scale: [1, 1, 1],
};

export const ROBOTO_SCENE_FONT: FontEntry = {
  id: "roboto",
  family: "Roboto",
  weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
  styles: ["normal", "italic"],
  subsets: ["latin"],
  defSubset: "latin",
  category: "sans-serif",
  type: "google",
};

export const DEFAULT_SCENE_WORDART: SceneWordArtSpec = {
  text: "TEXT",
  font: { entry: ROBOTO_SCENE_FONT, weight: 700, style: "normal" },
  size: 48,
  depth: 14,
  profile: "bevel",
  roundConvex: false,
  profileSegments: 3,
  customCurve: [0.3, 0.9, 0.7, 0.1],
  letterSpacing: 0,
  lineHeight: 1.15,
  align: "center",
  warpShape: "none",
  warpAmount: 0.5,
  frontColor: "#d4a82a",
  sideColor: "#7c5e16",
  backColor: "#7c5e16",
};

function copyTransform(transform: SceneTransform = DEFAULT_SCENE_TRANSFORM): SceneTransform {
  return {
    position: [...transform.position] as Vec3,
    rotation: [...transform.rotation] as Vec3,
    scale: [...transform.scale] as Vec3,
  };
}

export function createScenePrimitive(
  id: string,
  geometry: GlyphGeometryName = "cube",
  transform?: SceneTransform,
): ScenePrimitiveObject {
  return {
    id,
    kind: "primitive",
    name: geometry[0].toUpperCase() + geometry.slice(1),
    geometry,
    size: 60,
    color: "#d4a82a",
    transform: copyTransform(transform),
  };
}

export function createSceneWordArt(id: string, transform?: SceneTransform): SceneWordArtObject {
  return {
    id,
    kind: "wordart",
    name: "WordArt",
    wordArt: DEFAULT_SCENE_WORDART,
    parsedFont: null,
    fontStatus: "idle",
    fontError: null,
    fontLoadToken: 0,
    transform: copyTransform(transform),
  };
}

export function createSceneModel(id: string, filename = "Model", transform?: SceneTransform): SceneModelObject {
  const format = modelFormat(filename) ?? "obj";
  return {
    id,
    kind: "model",
    name: filename,
    filename,
    format,
    polygons: [],
    status: "idle",
    error: null,
    loadToken: 0,
    transform: copyTransform(transform),
  };
}

function updateObject(state: SceneState, id: string, update: (object: SceneObject) => SceneObject): SceneState {
  let changed = false;
  const objects = state.objects.map((object) => {
    if (object.id !== id) return object;
    const next = update(object);
    if (next !== object) changed = true;
    return next;
  });
  return changed ? { ...state, objects } : state;
}

export function sceneReducer(state: SceneState, action: SceneAction): SceneState {
  switch (action.type) {
    case "add":
      if (state.objects.some((object) => object.id === action.object.id)) return state;
      return { objects: [...state.objects, action.object], selectedId: action.object.id };
    case "remove": {
      const objects = state.objects.filter((object) => object.id !== action.id);
      if (objects.length === state.objects.length) return state;
      const selectedId = state.selectedId === action.id
        ? (objects.at(-1)?.id ?? null)
        : state.selectedId;
      return { objects, selectedId };
    }
    case "select":
      if (action.id !== null && !state.objects.some((object) => object.id === action.id)) return state;
      return state.selectedId === action.id ? state : { ...state, selectedId: action.id };
    case "transform":
      return updateObject(state, action.id, (object) => ({
        ...object,
        transform: { ...object.transform, ...action.patch },
      }));
    case "primitive":
      return updateObject(state, action.id, (object) => object.kind === "primitive" ? { ...object, ...action.patch } : object);
    case "wordart":
      return updateObject(state, action.id, (object) => object.kind === "wordart"
        ? { ...object, wordArt: { ...object.wordArt, ...action.patch } }
        : object);
    case "model-load-start":
      return updateObject(state, action.id, (object) => object.kind === "model" ? {
        ...object,
        name: action.filename,
        filename: action.filename,
        format: action.format,
        polygons: [],
        status: "loading",
        error: null,
        loadToken: action.token,
      } : object);
    case "model-load-success":
      return updateObject(state, action.id, (object) => object.kind === "model" && object.loadToken === action.token ? {
        ...object,
        polygons: action.polygons,
        status: "ready",
        error: null,
      } : object);
    case "model-load-failure":
      return updateObject(state, action.id, (object) => object.kind === "model" && object.loadToken === action.token ? {
        ...object,
        polygons: [],
        status: "error",
        error: action.error,
      } : object);
    case "font-load-start":
      return updateObject(state, action.id, (object) => object.kind === "wordart" ? {
        ...object,
        wordArt: { ...object.wordArt, font: action.font },
        parsedFont: null,
        fontStatus: "loading",
        fontError: null,
        fontLoadToken: action.token,
      } : object);
    case "font-load-success":
      return updateObject(state, action.id, (object) => object.kind === "wordart" && object.fontLoadToken === action.token ? {
        ...object,
        parsedFont: action.font,
        fontStatus: "ready",
        fontError: null,
      } : object);
    case "font-load-failure":
      return updateObject(state, action.id, (object) => object.kind === "wordart" && object.fontLoadToken === action.token ? {
        ...object,
        parsedFont: null,
        fontStatus: "error",
        fontError: action.error,
      } : object);
  }
}

function wordArtProfile(spec: SceneWordArtSpec): Profile {
  if (spec.profile === "flat") return "flat";
  if (spec.profile === "custom") return { curve: spec.customCurve, segments: spec.profileSegments };
  return { edge: spec.profile, raised: spec.profile === "round" ? spec.roundConvex : undefined, segments: spec.profileSegments };
}

export function sceneObjectPolygons(object: SceneObject): Polygon[] {
  if (object.kind === "primitive") {
    return recenterPolygons(resolveGeometry(object.geometry, { size: object.size, color: object.color }));
  }
  if (object.kind === "model") {
    return object.status === "ready" ? object.polygons : [];
  }
  const spec = object.wordArt;
  if (object.fontStatus !== "ready" || !object.parsedFont || !spec.text.trim()) return [];
  return recenterPolygons(composeText(object.parsedFont, spec.text, {
    size: spec.size,
    depth: spec.depth,
    profile: wordArtProfile(spec),
    letterSpacing: spec.letterSpacing,
    lineHeight: spec.lineHeight,
    align: spec.align,
    warp: { shape: spec.warpShape, amount: spec.warpAmount },
    faces: {
      front: { color: spec.frontColor },
      sides: { color: spec.sideColor },
      back: { color: spec.backColor },
    },
  }));
}

export function sceneHasRenderableObjects(state: SceneState): boolean {
  return state.objects.some((object) => sceneObjectPolygons(object).length > 0);
}

/** Flatten object-local meshes to the scale → XYZ rotation → translation order GlyphMesh uses. */
export function scenePolygons(state: SceneState): Polygon[] {
  return state.objects.flatMap((object) => {
    const { position, rotation, scale } = object.transform;
    return sceneObjectPolygons(object).map((polygon) => {
      const transformed: Polygon = {
        ...polygon,
        vertices: polygon.vertices.map((vertex) => {
          const scaled: Vec3 = [vertex[0] * scale[0], vertex[1] * scale[1], vertex[2] * scale[2]];
          const rotated = rotateVec3(scaled, rotation[0], rotation[1], rotation[2]);
          return [rotated[0] + position[0], rotated[1] + position[1], rotated[2] + position[2]];
        }),
      };
      // Let the renderer derive a geometric normal after rotation/non-uniform scale.
      delete (transformed as Polygon & { shadingNormal?: Vec3 }).shadingNormal;
      return transformed;
    });
  });
}

export interface LocalMeshFile {
  readonly name: string;
  readonly webkitRelativePath?: string;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface LocalMeshResource {
  readonly filename: string;
  readonly format: SceneModelFormat;
  readonly polygons: Polygon[];
  readonly warnings: readonly string[];
  dispose(): void;
}

export function modelFormat(filename: string): SceneModelFormat | null {
  const clean = filename.split(/[?#]/, 1)[0];
  const extension = clean.slice(clean.lastIndexOf(".") + 1).toLowerCase();
  return extension === "obj" || extension === "glb" || extension === "gltf" || extension === "stl"
    ? extension
    : null;
}

function fileKey(file: LocalMeshFile): string {
  return (file.webkitRelativePath || file.name).replace(/^\.\//, "");
}

function uriKey(uri: string): string {
  return decodeURIComponent(uri.split(/[?#]/, 1)[0]).replace(/^\.\//, "");
}

function wrapParseResult(filename: string, format: SceneModelFormat, result: ParseResult): LocalMeshResource {
  if (!result.polygons.length) {
    result.dispose();
    throw new Error(`${filename} contains no renderable polygons`);
  }
  return {
    filename,
    format,
    polygons: recenterPolygons(result.polygons),
    warnings: result.warnings,
    dispose: result.dispose,
  };
}

/** Parse local geometry without blob-URL extension guessing. Companion .bin files are resolved for .gltf. */
export async function loadLocalSceneMesh(files: readonly LocalMeshFile[]): Promise<LocalMeshResource> {
  const primaries = files.filter((file) => modelFormat(file.name) !== null);
  if (primaries.length !== 1) {
    throw new Error(primaries.length === 0
      ? "Choose an OBJ, GLB, glTF, or STL file"
      : "Choose one model at a time (glTF companion .bin files may be selected with it)");
  }
  const primary = primaries[0];
  const format = modelFormat(primary.name)!;
  let result: ParseResult;
  if (format === "obj") {
    result = parseObj(await primary.text());
  } else if (format === "stl") {
    result = parseStl(new Uint8Array(await primary.arrayBuffer()));
  } else if (format === "glb") {
    result = parseGltf(await primary.arrayBuffer());
  } else {
    const companions = files.filter((file) => file !== primary);
    const bytes = await Promise.all(companions.map(async (file) => [fileKey(file), new Uint8Array(await file.arrayBuffer())] as const));
    const byPath = new Map<string, Uint8Array>();
    for (const [path, data] of bytes) {
      byPath.set(path, data);
      byPath.set(path.slice(path.lastIndexOf("/") + 1), data);
    }
    result = parseGltf(await primary.arrayBuffer(), {
      baseUrl: `https://local.invalid/${encodeURIComponent(primary.name)}`,
      resolveBuffer: (uri) => {
        const key = uriKey(uri);
        const value = byPath.get(key) ?? byPath.get(key.slice(key.lastIndexOf("/") + 1));
        if (!value) throw new Error(`Missing glTF companion buffer: ${uri}`);
        return value;
      },
    });
  }
  return wrapParseResult(primary.name, format, result);
}

type SceneDispatch = (action: SceneAction) => void;
type MeshLoader = (files: readonly LocalMeshFile[]) => Promise<LocalMeshResource>;
type FontLoader = (entry: FontEntry, weight?: number, style?: FontStyle) => Promise<ParsedFont>;

/** Owns async model resources and rejects late completions after a newer selection. */
export class SceneMeshImporter {
  readonly #dispatch: SceneDispatch;
  readonly #loader: MeshLoader;
  readonly #active = new Map<string, { token: number; dispose: (() => void) | null }>();
  #token = 0;

  constructor(dispatch: SceneDispatch, loader: MeshLoader = loadLocalSceneMesh) {
    this.#dispatch = dispatch;
    this.#loader = loader;
  }

  async load(id: string, files: readonly LocalMeshFile[]): Promise<void> {
    const primary = files.find((file) => modelFormat(file.name) !== null);
    if (!primary) throw new Error("Choose an OBJ, GLB, glTF, or STL file");
    const format = modelFormat(primary.name)!;
    const token = ++this.#token;
    this.#active.get(id)?.dispose?.();
    this.#active.set(id, { token, dispose: null });
    this.#dispatch({ type: "model-load-start", id, token, filename: primary.name, format });
    try {
      const resource = await this.#loader(files);
      const active = this.#active.get(id);
      if (!active || active.token !== token) {
        resource.dispose();
        return;
      }
      active.dispose = resource.dispose;
      this.#dispatch({ type: "model-load-success", id, token, polygons: resource.polygons });
    } catch (error) {
      const active = this.#active.get(id);
      if (!active || active.token !== token) return;
      this.#dispatch({ type: "model-load-failure", id, token, error: (error as Error).message });
    }
  }

  remove(id: string): void {
    this.#active.get(id)?.dispose?.();
    this.#active.delete(id);
  }

  dispose(): void {
    for (const resource of this.#active.values()) resource.dispose?.();
    this.#active.clear();
  }
}

/** Applies the same stale-load rule to font changes and clears old text while loading. */
export class SceneFontImporter {
  readonly #dispatch: SceneDispatch;
  readonly #loader: FontLoader;
  readonly #tokens = new Map<string, number>();
  #token = 0;

  constructor(dispatch: SceneDispatch, loader: FontLoader = loadGoogleFont) {
    this.#dispatch = dispatch;
    this.#loader = loader;
  }

  async load(id: string, font: SceneFontSpec): Promise<void> {
    const token = ++this.#token;
    this.#tokens.set(id, token);
    this.#dispatch({ type: "font-load-start", id, token, font });
    try {
      const parsed = await this.#loader(font.entry, font.weight, font.style);
      if (this.#tokens.get(id) !== token) return;
      this.#dispatch({ type: "font-load-success", id, token, font: parsed });
    } catch (error) {
      if (this.#tokens.get(id) !== token) return;
      this.#dispatch({ type: "font-load-failure", id, token, error: (error as Error).message });
    }
  }

  /** Invalidates any pending request and clears the old mesh for an invalid selection. */
  reject(id: string, font: SceneFontSpec, error: string): void {
    const token = ++this.#token;
    this.#tokens.set(id, token);
    this.#dispatch({ type: "font-load-start", id, token, font });
    this.#dispatch({ type: "font-load-failure", id, token, error });
  }

  remove(id: string): void {
    this.#tokens.delete(id);
  }

  dispose(): void {
    this.#tokens.clear();
  }
}
