import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import "./print-app.css";
import {
  loadImageBitmap,
  drawAdjustedToWidth,
  getGrayscale,
  adjustGray,
  DEFAULT_LUMA_WEIGHTS,
  ditherBits,
  invertDitherBits,
  renderBitsPreview,
  renderAsciiArt,
  packRowsMsb,
  PRINT_WIDTH,
  GLYPHCSS_CELL_ASPECT,
} from "../../lib/raster.js";
import { invertBits, buildJob } from "../../lib/tspl.js";
import { Printer, isWebSerialSupported } from "../../lib/printer.js";
import { takePendingPreset } from "../../lib/preset-transfer.js";
import { RasterSourceState, type RasterFrame, type SourceMode } from "../../lib/source-state";
import { PrintShell, PrintBody, PrintRail, PrintMain, PrintTray, PrintMobileTabs } from "./PrintShell";
import { Dock } from "../Dock/Dock";
import { useDockGui } from "../Dock/slots";
import { useFolder, useOption, useSlider, useToggle } from "../Dock/primitives";
import { useGlyphOutputSync } from "./stageShared";
import type { PmRenderMode } from "./stageShared";
import { ImageRail, DEFAULT_IMAGE_ADJUSTMENTS, type ImageAdjustments, type DitherMethod } from "./ImageMode";
import { ThreeDRail, ThreeDStage, ThreeDDockFolder } from "./ThreeDMode";
import type { GlyphGeometryName } from "@glyphcss/core";
import { WordArtRail, WordArtStage, WordArtDockFolder, useWordArtFont } from "./WordArtMode";
import { SceneDockFolder, SceneRail, SceneStage } from "./SceneMode";
import {
  ROBOTO_SCENE_FONT,
  SceneFontImporter,
  SceneMeshImporter,
  createSceneModel,
  createScenePrimitive,
  createSceneWordArt,
  modelFormat,
  scenePolygons,
  sceneReducer,
  type ScenePrimitiveObject,
  type SceneState,
  type SceneTransform,
  type SceneWordArtObject,
} from "../../lib/scene";
import { PaperStage, type ZoomMode, type PaperOrbitHandlers } from "./PaperStage";
import { loadStickerTiles, useShapeTiles, type StickerTile } from "./galleryTray";

// inkless's workbench: a left rail for SOURCE configuration (mode switcher +
// per-mode fields), a center stage whose ONLY visible surface is the true
// 1:1-dot paper preview (the 3D/WordArt glyphcss scenes are hidden RASTER
// ENGINES, not a second view — see ThreeDMode.tsx/WordArtMode.tsx's
// `.pm-engine`), a floating right Dock for print settings + the primary
// Connect/Print actions, and a footer gallery of one-click presets.
// The shell reuses the reference workbench's rail/main/dock/tray structure.

type Mode = SourceMode;
type LogKind = "" | "ok" | "error";
interface LogLine { readonly id: number; readonly text: string; readonly kind: LogKind }

let logId = 0;

const THREE_D_SHAPES_DEFAULT: GlyphGeometryName = "cube";

function ModeSwitch({ mode, onMode }: { readonly mode: Mode; readonly onMode: (m: Mode) => void }) {
  const items: { id: Mode; label: string }[] = [
    { id: "3d", label: "3D" },
    { id: "image", label: "Image" },
    { id: "wordart", label: "WordArt" },
    { id: "scene", label: "Scene" },
  ];
  return (
    <div className="gx-toggle pm-mode-switch">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className={`gx-toggle-btn gx-toggle-text${mode === item.id ? " is-active" : ""}`}
          onClick={() => onMode(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

// Print Settings folder: Density and the post-dither bit Invert (burn/skip
// polarity swap, independent of source) apply to every mode, so they always
// show here. Dither method + threshold are hidden in Image mode — there
// they move into the rail (ImageMode.tsx's ImageRail) alongside the other
// image-specific adjustments, since a photo's dither/threshold genuinely
// belongs with brightness/contrast/tint as "how this image becomes the
// 1-bit result," not split across two panels.
function PrintSettingsFolder({ showDither, ditherMethod, onDither, threshold, onThreshold, density, onDensity, invert, onInvert }: {
  readonly showDither: boolean;
  readonly ditherMethod: DitherMethod;
  readonly onDither: (m: DitherMethod) => void;
  readonly threshold: number;
  readonly onThreshold: (v: number) => void;
  readonly density: number;
  readonly onDensity: (v: number) => void;
  readonly invert: boolean;
  readonly onInvert: (v: boolean) => void;
}): null {
  const gui = useDockGui();
  const folder = useFolder(gui, "Print Settings");
  const ditherCtrl = useOption(folder, "Dither", { Threshold: "threshold", "Floyd–Steinberg": "floyd-steinberg" }, ditherMethod, onDither);
  const thresholdCtrl = useSlider(folder, "Threshold", { min: 0, max: 255, step: 1 }, threshold, onThreshold);
  useSlider(folder, "Density", { min: 1, max: 15, step: 1 }, density, onDensity);
  useToggle(folder, "Invert", invert, onInvert);
  useEffect(() => {
    ditherCtrl?.setVisible(showDither);
    thresholdCtrl?.setVisible(showDither);
  }, [ditherCtrl, thresholdCtrl, showDither]);
  return null;
}

export default function PrintApp() {
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const printerRef = useRef<Printer | null>(null);
  if (!printerRef.current) printerRef.current = new Printer();

  const bitsRef = useRef<Uint8Array | null>(null);
  const dimsRef = useRef({ width: 0, height: 0 });
  const sourcesRef = useRef<RasterSourceState | null>(null);
  if (!sourcesRef.current) sourcesRef.current = new RasterSourceState("3d");
  const imageSourceRef = useRef<
    | { readonly kind: "bitmap"; readonly bitmap: ImageBitmap | HTMLImageElement }
    | { readonly kind: "ascii"; readonly art: string }
    | null
  >(null);
  const imageLoadGenerationRef = useRef(0);

  // ── Mode + source state ───────────────────────────────────────────────
  const [mode, setMode] = useState<Mode>("3d");
  const [fileLabel, setFileLabel] = useState("no image chosen");
  const [dims, setDims] = useState({ width: PRINT_WIDTH, height: 0 });
  const [hasSource, setHasSource] = useState(false);
  const [liveStageHost, setLiveStageHost] = useState<HTMLElement | null>(null);

  // ── Print settings shared across modes ─────────────────────────────────
  const [ditherMethod, setDitherMethod] = useState<DitherMethod>("threshold");
  const [threshold, setThreshold] = useState(128);
  const [density, setDensity] = useState(10);
  const [invert, setInvert] = useState(false);
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const printSettingsRef = useRef({ ditherMethod, threshold, invert });
  printSettingsRef.current = { ditherMethod, threshold, invert };

  // ── Image mode adjustments ───────────────────────────────────────────────
  const [imageAdjustments, setImageAdjustmentsState] = useState<ImageAdjustments>(DEFAULT_IMAGE_ADJUSTMENTS);
  const imageAdjustmentsRef = useRef(imageAdjustments);
  imageAdjustmentsRef.current = imageAdjustments;
  const setImageAdjustments = useCallback((partial: Partial<ImageAdjustments>) => {
    setImageAdjustmentsState((prev) => ({ ...prev, ...partial }));
  }, []);

  // ── 3D mode state ─────────────────────────────────────────────────────
  const [shape, setShape] = useState<GlyphGeometryName>(THREE_D_SHAPES_DEFAULT);
  const [rotX, setRotX] = useState(24);
  const [rotY, setRotY] = useState(-32);
  const [zoom3d, setZoom3d] = useState(60);
  const [renderMode3d, setRenderMode3d] = useState<PmRenderMode>("solid");
  const [glyphPalette3d, setGlyphPalette3d] = useState("default");

  // ── WordArt mode state ────────────────────────────────────────────────
  const [waText, setWaText] = useState("PM290");
  const [familyInput, setFamilyInput] = useState("Roboto");
  const [waSize, setWaSize] = useState(120);
  const [waDepth, setWaDepth] = useState(24);
  const [waTurn, setWaTurn] = useState(0);
  const [waTilt, setWaTilt] = useState(14);
  const [renderModeWa, setRenderModeWa] = useState<PmRenderMode>("solid");
  const [glyphPaletteWa, setGlyphPaletteWa] = useState("default");
  const wordArtFont = useWordArtFont();
  const commitFamily = useCallback(() => wordArtFont.pickFamily(familyInput), [wordArtFont, familyInput]);

  // ── Scene composition state ───────────────────────────────────────────
  const [scene, dispatchScene] = useReducer(sceneReducer, undefined, (): SceneState => ({
    objects: [createScenePrimitive("scene-1", "cube")],
    selectedId: "scene-1",
  }));
  const sceneIdRef = useRef(1);
  const sceneMeshImporterRef = useRef<SceneMeshImporter | null>(null);
  const sceneFontImporterRef = useRef<SceneFontImporter | null>(null);
  if (!sceneMeshImporterRef.current) sceneMeshImporterRef.current = new SceneMeshImporter(dispatchScene);
  if (!sceneFontImporterRef.current) sceneFontImporterRef.current = new SceneFontImporter(dispatchScene);
  const [sceneRotX, setSceneRotX] = useState(68);
  const [sceneRotY, setSceneRotY] = useState(-24);
  const [sceneZoom, setSceneZoom] = useState(3);
  const [renderModeScene, setRenderModeScene] = useState<PmRenderMode>("solid");
  const [glyphPaletteScene, setGlyphPaletteScene] = useState("default");

  // ── Connection / job state ───────────────────────────────────────────────
  const [connected, setConnected] = useState(false);
  const [printerAction, setPrinterAction] = useState<"connect" | "print" | null>(null);
  const [printable, setPrintable] = useState(false);
  const [status, setStatus] = useState<{ text: string; kind: LogKind }>({ text: "not connected", kind: "" });
  const [log, setLog] = useState<LogLine[]>([]);
  const logRef = useRef<HTMLDivElement | null>(null);

  // ── Mobile drawer ─────────────────────────────────────────────────────
  const [mobilePanel, setMobilePanel] = useState<"rail" | "controls" | "presets" | null>(null);
  useEffect(() => {
    if (!mobilePanel) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMobilePanel(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobilePanel]);

  const appendLog = useCallback((text: string, kind: LogKind = "") => {
    setLog((prev) => [...prev, { id: logId++, text, kind }]);
  }, []);
  useEffect(() => () => {
    sceneMeshImporterRef.current?.dispose();
    sceneFontImporterRef.current?.dispose();
    void printerRef.current?.disconnect().catch(() => {});
  }, []);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  const publishFrame = useCallback((frame: RasterFrame | null) => {
    const canvas = previewCanvasRef.current;
    if (!frame?.bits || !canvas) {
      bitsRef.current = null;
      dimsRef.current = { width: 0, height: 0 };
      setDims({ width: PRINT_WIDTH, height: 0 });
      setHasSource(false);
      setPrintable(false);
      return;
    }
    bitsRef.current = frame.bits;
    dimsRef.current = { width: frame.width, height: frame.height };
    renderBitsPreview(frame.bits, frame.width, frame.height, canvas);
    setDims({ width: frame.width, height: frame.height });
    setHasSource(true);
    setPrintable(printerRef.current!.connected);
  }, []);

  const invalidateSceneFrame = useCallback(() => {
    sourcesRef.current!.clear("scene");
    if (sourcesRef.current!.active === "scene") publishFrame(null);
  }, [publishFrame]);

  const nextSceneY = useCallback((halfExtent: number) => {
    let maxY = -Infinity;
    for (const polygon of scenePolygons(scene)) for (const vertex of polygon.vertices) maxY = Math.max(maxY, vertex[1]);
    return Number.isFinite(maxY) ? maxY + halfExtent + 18 : 0;
  }, [scene]);

  const addScenePrimitive = useCallback(() => {
    invalidateSceneFrame();
    const id = `scene-${++sceneIdRef.current}`;
    dispatchScene({ type: "add", object: createScenePrimitive(id, "cube", {
      position: [0, nextSceneY(30), 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    }) });
  }, [invalidateSceneFrame, nextSceneY]);

  const addSceneWordArt = useCallback(() => {
    invalidateSceneFrame();
    const id = `scene-${++sceneIdRef.current}`;
    const object = createSceneWordArt(id, {
      position: [0, nextSceneY(90), 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    });
    dispatchScene({ type: "add", object });
    void sceneFontImporterRef.current!.load(id, object.wordArt.font);
  }, [invalidateSceneFrame, nextSceneY]);

  const addSceneModel = useCallback((files: readonly File[]) => {
    const primary = files.find((file) => modelFormat(file.name));
    if (!primary) {
      appendLog("choose an OBJ, GLB, glTF, or STL model", "error");
      return;
    }
    invalidateSceneFrame();
    const id = `scene-${++sceneIdRef.current}`;
    dispatchScene({ type: "add", object: createSceneModel(id, primary.name, {
      position: [0, nextSceneY(30), 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    }) });
    void sceneMeshImporterRef.current!.load(id, files).catch((error: unknown) => {
      appendLog(`failed to load model: ${(error as Error).message}`, "error");
    });
  }, [appendLog, invalidateSceneFrame, nextSceneY]);

  const removeSceneObject = useCallback((id: string) => {
    const object = scene.objects.find((candidate) => candidate.id === id);
    if (object?.kind === "model") sceneMeshImporterRef.current?.remove(id);
    if (object?.kind === "wordart") sceneFontImporterRef.current?.remove(id);
    invalidateSceneFrame();
    dispatchScene({ type: "remove", id });
  }, [invalidateSceneFrame, scene.objects]);

  const updateScenePrimitive = useCallback((id: string, patch: Partial<ScenePrimitiveObject>) => {
    invalidateSceneFrame();
    dispatchScene({ type: "primitive", id, patch });
  }, [invalidateSceneFrame]);
  const updateSceneWordArt = useCallback((id: string, patch: Partial<SceneWordArtObject["wordArt"]>) => {
    invalidateSceneFrame();
    dispatchScene({ type: "wordart", id, patch });
  }, [invalidateSceneFrame]);
  const updateSceneTransform = useCallback((id: string, patch: Partial<SceneTransform>) => {
    invalidateSceneFrame();
    dispatchScene({ type: "transform", id, patch });
  }, [invalidateSceneFrame]);
  const pickSceneFont = useCallback((id: string, family: string) => {
    const object = scene.objects.find((candidate): candidate is SceneWordArtObject => candidate.id === id && candidate.kind === "wordart");
    if (!object) return;
    const wanted = family.trim().toLowerCase();
    const entry = wordArtFont.catalog.find((font) => font.family.toLowerCase() === wanted)
      ?? (wanted === "roboto" ? ROBOTO_SCENE_FONT : null);
    if (!entry) {
      const error = `Unknown font: ${family.trim()}`;
      invalidateSceneFrame();
      sceneFontImporterRef.current!.reject(id, object.wordArt.font, error);
      appendLog(error, "error");
      return;
    }
    if (object.wordArt.font.entry.id === entry.id && object.fontStatus === "ready") return;
    invalidateSceneFrame();
    void sceneFontImporterRef.current!.load(id, { entry, weight: entry.weights.includes(700) ? 700 : entry.weights[0], style: "normal" });
  }, [appendLog, invalidateSceneFrame, scene.objects, wordArtFont.catalog]);

  const onSceneRenderableChange = useCallback((renderable: boolean) => {
    if (renderable) return;
    invalidateSceneFrame();
  }, [invalidateSceneFrame]);

  // Every producer names its mode. Late image decodes and stale engine
  // frames may update their own saved source, but cannot replace the preview.
  const redither = useCallback((owner: Mode, level: number, method: DitherMethod, invertOn: boolean) => {
    const frame = sourcesRef.current!.get(owner);
    if (!frame) return;
    let bits = ditherBits(frame.gray, frame.width, frame.height, method, level);
    if (invertOn) bits = invertDitherBits(bits);
    sourcesRef.current!.setBits(owner, bits);
    if (sourcesRef.current!.active === owner) publishFrame(sourcesRef.current!.get(owner));
  }, [publishFrame]);

  const runImagePipeline = useCallback((bitmap: ImageBitmap | HTMLImageElement, adj: ImageAdjustments) => {
    const source = sourceCanvasRef.current;
    if (!source) return;
    const dimsResult = drawAdjustedToWidth(bitmap, source, {
      width: PRINT_WIDTH,
      rotate: adj.rotate,
      scalePercent: adj.scalePercent,
    });
    const weights = {
      r: DEFAULT_LUMA_WEIGHTS.r * adj.tintR,
      g: DEFAULT_LUMA_WEIGHTS.g * adj.tintG,
      b: DEFAULT_LUMA_WEIGHTS.b * adj.tintB,
    };
    const rawGray = getGrayscale(source, weights);
    const gray = adjustGray(rawGray, {
      brightness: adj.brightness,
      contrast: adj.contrast,
      gamma: adj.gamma,
      invert: adj.invert,
    });
    sourcesRef.current!.setGray("image", gray, dimsResult.width, dimsResult.height);
    const settings = printSettingsRef.current;
    redither("image", settings.threshold, settings.ditherMethod, settings.invert);
  }, [redither]);

  useEffect(() => {
    const source = imageSourceRef.current;
    if (sourcesRef.current!.active === "image" && source?.kind === "bitmap") {
      runImagePipeline(source.bitmap, imageAdjustments);
    }
  }, [imageAdjustments, runImagePipeline]);

  const selectMode = useCallback((next: Mode) => {
    sourcesRef.current!.activate(next);
    setMode(next);
    const imageSource = imageSourceRef.current;
    if (next === "image" && imageSource?.kind === "bitmap") {
      runImagePipeline(imageSource.bitmap, imageAdjustmentsRef.current);
      return;
    }
    if (sourcesRef.current!.get(next)) {
      const settings = printSettingsRef.current;
      redither(next, settings.threshold, settings.ditherMethod, settings.invert);
    } else {
      publishFrame(null);
    }
  }, [publishFrame, redither, runImagePipeline]);

  const handleFile = useCallback(async (file: File | undefined | null) => {
    if (!file || !file.type.startsWith("image/")) {
      appendLog(`not an image: ${file?.name ?? "unknown"}`, "error");
      return;
    }
    const generation = ++imageLoadGenerationRef.current;
    imageSourceRef.current = null;
    sourcesRef.current!.clear("image");
    if (sourcesRef.current!.active === "image") publishFrame(null);
    try {
      setFileLabel(`loading ${file.name}…`);
      const bitmap = await loadImageBitmap(file);
      if (generation !== imageLoadGenerationRef.current) return;
      imageSourceRef.current = { kind: "bitmap", bitmap };
      runImagePipeline(bitmap, imageAdjustmentsRef.current);
      setFileLabel(file.name);
      appendLog(`loaded ${file.name}`, "ok");
    } catch (err) {
      if (generation !== imageLoadGenerationRef.current) return;
      appendLog(`failed to load image: ${(err as Error).message}`, "error");
      setFileLabel("no image chosen");
    }
  }, [appendLog, runImagePipeline, publishFrame]);

  // Feeds a rendered ASCII string (a gallery sticker or a live object-mode
  // engine's own `<pre>`) through the SAME redither step Image mode's
  // pipeline ends with — this is what makes the paper preview the actual
  // raster pipeline output for every mode, not a second implementation of
  // it. GLYPHCSS_CELL_ASPECT corrects for glyphcss's own tall-cell grid
  // convention (see raster.js's renderAsciiArt doc — the wordart
  // thin-strip diagnosis): every art string reaching this function was
  // rendered BY glyphcss (stickers included — they were baked from the
  // same renderer), so it always applies here, never the square-cell
  // default.
  const loadAsciiIntoStage = useCallback((owner: Mode, art: string) => {
    const source = sourceCanvasRef.current;
    if (!source) return;
    if (!art.trim()) {
      sourcesRef.current!.clear(owner);
      if (sourcesRef.current!.active === owner) publishFrame(null);
      return;
    }
    const dimsResult = renderAsciiArt(art, source, PRINT_WIDTH, GLYPHCSS_CELL_ASPECT);
    sourcesRef.current!.setGray(owner, getGrayscale(source), dimsResult.width, dimsResult.height);
    const settings = printSettingsRef.current;
    redither(owner, settings.threshold, settings.ditherMethod, settings.invert);
  }, [redither, publishFrame]);

  // A Scene object revision resets the observer's text de-duplication. The
  // rendered text may be byte-identical after deleting an occluded object,
  // but that completed render must still repopulate the frame we invalidated.
  const sceneRenderRevision = mode === "scene" ? scene.objects : null;
  const syncLiveArt = useCallback(
    (art: string) => loadAsciiIntoStage(mode, art),
    [loadAsciiIntoStage, mode, sceneRenderRevision],
  );
  useGlyphOutputSync(mode !== "image" ? liveStageHost : null, syncLiveArt);

  // A gallery card's ASCII art can also arrive via a page navigation from
  // /gallery/ (sessionStorage handoff — lib/preset-transfer.js), same as before.
  useEffect(() => {
    const art = takePendingPreset();
    if (!art) return;
    imageLoadGenerationRef.current += 1;
    imageSourceRef.current = { kind: "ascii", art };
    selectMode("image");
    setFileLabel("loaded from gallery");
    loadAsciiIntoStage("image", art);
    appendLog("loaded preset from gallery", "ok");
    // Mount-only: this consumes a one-shot sessionStorage handoff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appendLog, loadAsciiIntoStage, selectMode]);

  // Shared print adjustments always target the active mode's saved gray frame.
  const onDitherChange = useCallback((method: DitherMethod) => {
    setDitherMethod(method);
    redither(sourcesRef.current!.active, threshold, method, invert);
  }, [threshold, invert, redither]);

  const onThresholdChange = useCallback((level: number) => {
    setThreshold(level);
    redither(sourcesRef.current!.active, level, ditherMethod, invert);
  }, [ditherMethod, invert, redither]);

  const onInvertChange = useCallback((next: boolean) => {
    setInvert(next);
    redither(sourcesRef.current!.active, threshold, ditherMethod, next);
  }, [threshold, ditherMethod, redither]);

  const onConnect = useCallback(async () => {
    if (printerAction !== null) return;
    setPrinterAction("connect");
    if (printerRef.current!.connected) {
      try {
        await printerRef.current!.disconnect();
        setConnected(false);
        setPrintable(false);
        setStatus({ text: "not connected", kind: "" });
        appendLog("disconnected", "ok");
      } catch (err) {
        appendLog(`disconnect failed: ${(err as Error).message}`, "error");
      } finally {
        setPrinterAction(null);
      }
      return;
    }
    setStatus({ text: "connecting…", kind: "" });
    try {
      await printerRef.current!.connect((msg: string) => {
        appendLog(msg);
        if (msg === "disconnected") {
          setConnected(false);
          setPrintable(false);
          setStatus({ text: "not connected", kind: "error" });
        }
      });
      setStatus({ text: "connected", kind: "ok" });
    } catch (err) {
      setStatus({ text: "not connected", kind: "error" });
      appendLog(`connect failed: ${(err as Error).message}`, "error");
    } finally {
      const ready = printerRef.current!.connected;
      setConnected(ready);
      setPrintable(!!bitsRef.current && ready);
      setPrinterAction(null);
    }
  }, [appendLog, printerAction]);

  const onPrint = useCallback(async () => {
    const bits = bitsRef.current;
    if (!bits || printerAction !== null) return;
    setPrinterAction("print");
    try {
      const { width, height } = dimsRef.current;
      const packed = packRowsMsb(bits, width, height);
      const inverted = invertBits(packed);
      const job = buildJob({ heightDots: height, packedBytes: inverted, density });
      const ok = await printerRef.current!.print(job, (msg: string) => appendLog(msg));
      setStatus({ text: ok ? "printed" : "connected", kind: ok ? "ok" : "" });
    } catch (err) {
      appendLog(`print failed: ${(err as Error).message}`, "error");
      const ready = printerRef.current!.connected;
      setStatus({ text: ready ? "connected" : "not connected", kind: ready ? "" : "error" });
    } finally {
      const ready = printerRef.current!.connected;
      setConnected(ready);
      setPrintable(!!bitsRef.current && ready);
      setPrinterAction(null);
    }
  }, [appendLog, density, printerAction]);

  const saveImage = useCallback(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !bitsRef.current) return;
    const link = document.createElement("a");
    link.download = "inkless-label.png";
    link.href = canvas.toDataURL("image/png");
    link.click();
  }, []);

  // ── Footer gallery: pregenerated stickers + 3D primitives ────────────────
  const stickerTiles = useMemo(() => loadStickerTiles(), []);
  const shapeTiles = useShapeTiles();

  const applySticker = useCallback((tile: StickerTile) => {
    imageLoadGenerationRef.current += 1;
    imageSourceRef.current = { kind: "ascii", art: tile.art };
    selectMode("image");
    setFileLabel(`gallery: ${tile.label}`);
    loadAsciiIntoStage("image", tile.art);
    appendLog(`loaded gallery sticker "${tile.label}"`, "ok");
    setMobilePanel(null);
  }, [loadAsciiIntoStage, appendLog, selectMode]);

  const applyShapeTile = useCallback((id: GlyphGeometryName) => {
    selectMode("3d");
    setShape(id);
    setMobilePanel(null);
  }, [selectMode]);

  // ── Full-stage image drag and drop ───────────────────────────────────────
  const [dragActive, setDragActive] = useState(false);
  const dragCounter = useRef(0);
  const onDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current += 1;
    setDragActive(true);
  }, []);
  const onDragOver = useCallback((e: React.DragEvent) => { e.preventDefault(); }, []);
  const onDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = Math.max(0, dragCounter.current - 1);
    if (dragCounter.current === 0) setDragActive(false);
  }, []);
  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = 0;
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    selectMode("image");
    void handleFile(file);
  }, [handleFile, selectMode]);

  // Dragging the paper orbits object modes. WordArt auto-fits; 3D and Scene
  // also support wheel zoom.
  const dragRef = useRef({ dragging: false, x: 0, y: 0 });
  const onPaperPointerDown = useCallback((e: React.PointerEvent) => {
    dragRef.current = { dragging: true, x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);
  const onPaperPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragRef.current.dragging) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    dragRef.current.x = e.clientX;
    dragRef.current.y = e.clientY;
    if (mode === "3d") {
      setRotY((r) => r + dx * 0.4);
      setRotX((r) => Math.max(-89, Math.min(89, r - dy * 0.4)));
    } else if (mode === "scene") {
      setSceneRotY((r) => r + dx * 0.4);
      setSceneRotX((r) => Math.max(-89, Math.min(89, r - dy * 0.4)));
    } else if (mode === "wordart") {
      setWaTurn((t) => t + dx * 0.4);
      setWaTilt((t) => Math.max(-85, Math.min(85, t + dy * 0.4)));
    }
  }, [mode]);
  const onPaperPointerUp = useCallback((e: React.PointerEvent) => {
    dragRef.current.dragging = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* pointer already released */ }
  }, []);
  const onPaperWheel = useCallback((e: React.WheelEvent) => {
    if (mode !== "3d" && mode !== "scene") return;
    const factor = Math.pow(0.95, e.deltaY * 0.02);
    if (mode === "3d") setZoom3d((z) => Math.max(10, Math.min(180, z * factor)));
    else setSceneZoom((z) => Math.max(0.2, Math.min(12, z * factor)));
  }, [mode]);

  const orbit: PaperOrbitHandlers | undefined = mode === "3d" || mode === "wordart" || mode === "scene"
    ? { onPointerDown: onPaperPointerDown, onPointerMove: onPaperPointerMove, onPointerUp: onPaperPointerUp, onWheel: mode === "3d" || mode === "scene" ? onPaperWheel : undefined }
    : undefined;

  const webSerialSupported = isWebSerialSupported();
  const printerBusy = printerAction !== null || printerRef.current.busy;

  return (
    <PrintShell>
      <PrintBody>
        <PrintRail id="pm-rail-panel" title="Source" open={mobilePanel === "rail"}>
          <ModeSwitch mode={mode} onMode={selectMode} />
          {mode === "image" && (
            <ImageRail
              adjustments={imageAdjustments}
              onAdjustments={setImageAdjustments}
              ditherMethod={ditherMethod}
              onDither={onDitherChange}
              threshold={threshold}
              onThreshold={onThresholdChange}
            />
          )}
          {mode === "3d" && <ThreeDRail shape={shape} onShape={setShape} />}
          {mode === "wordart" && (
            <WordArtRail
              text={waText}
              onText={setWaText}
              familyInput={familyInput}
              onFamilyInput={setFamilyInput}
              onCommitFamily={commitFamily}
              catalog={wordArtFont.catalog}
              status={wordArtFont.status}
            />
          )}
          {mode === "scene" && (
            <SceneRail
              scene={scene}
              catalog={wordArtFont.catalog}
              onAddPrimitive={addScenePrimitive}
              onAddWordArt={addSceneWordArt}
              onAddModel={addSceneModel}
              onSelect={(id) => dispatchScene({ type: "select", id })}
              onRemove={removeSceneObject}
              onPrimitive={(id, geometry) => updateScenePrimitive(id, { geometry, name: geometry[0].toUpperCase() + geometry.slice(1) })}
              onWordArt={updateSceneWordArt}
              onFontFamily={pickSceneFont}
            />
          )}
        </PrintRail>

        <PrintMain>
          <div
            className="pm-stage"
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            {mode === "3d" && (
              <ThreeDStage
                shape={shape} rotX={rotX} rotY={rotY}
                zoom={zoom3d} onZoom={setZoom3d} renderMode={renderMode3d} glyphPalette={glyphPalette3d}
                containerRef={setLiveStageHost}
              />
            )}
            {mode === "wordart" && (
              <WordArtStage
                font={wordArtFont.font} text={waText} size={waSize} depth={waDepth}
                turn={waTurn} tilt={waTilt}
                renderMode={renderModeWa} glyphPalette={glyphPaletteWa}
                containerRef={setLiveStageHost}
              />
            )}
            {mode === "scene" && (
              <SceneStage
                scene={scene}
                rotX={sceneRotX} rotY={sceneRotY} zoom={sceneZoom} onZoom={setSceneZoom}
                renderMode={renderModeScene} glyphPalette={glyphPaletteScene}
                containerRef={setLiveStageHost}
                onRenderableChange={onSceneRenderableChange}
              />
            )}
            <PaperStage
              canvasRef={previewCanvasRef}
              hasSource={hasSource}
              width={dims.width}
              height={dims.height}
              zoomMode={zoomMode}
              onZoomMode={setZoomMode}
              fullHeight={mode === "image"}
              orbit={orbit}
              chooseFile={mode === "image" && !hasSource ? { onFile: handleFile, label: "scaled to 384px wide, any aspect ratio" } : undefined}
              sourceLabel={mode === "image" ? fileLabel : undefined}
            />
            {dragActive && (
              <div className="drop-overlay"><span>Drop an image to print</span></div>
            )}
          </div>
          <canvas ref={sourceCanvasRef} hidden />
        </PrintMain>

        <Dock
          id="pm-controls-panel"
          className={mobilePanel === "controls" ? "is-mobile-open" : ""}
          header={
            <div className="pm-dock-actions">
              <span className={`badge${status.kind ? ` ${status.kind}` : ""}`}>{status.text}</span>
              <div className="pm-dock-actions__buttons">
                <button type="button" className="btn secondary" disabled={printerBusy || !webSerialSupported} onClick={onConnect}>
                  {connected ? "disconnect" : "connect"}
                </button>
                <button type="button" className="btn accent" disabled={printerBusy || !printable} onClick={onPrint}>
                  print
                </button>
              </div>
            </div>
          }
        >
          <button type="button" className="btn secondary" disabled={!hasSource} onClick={saveImage}>Save PNG</button>
          <p className="pm-hint">Pair PM290 in Bluetooth settings, close the phone app, then connect.</p>
          <PrintSettingsFolder
            showDither={mode !== "image"}
            ditherMethod={ditherMethod} onDither={onDitherChange}
            threshold={threshold} onThreshold={onThresholdChange}
            density={density} onDensity={setDensity}
            invert={invert} onInvert={onInvertChange}
          />
          {mode === "3d" && (
            <ThreeDDockFolder
              shape={shape} rotX={rotX} onRotX={setRotX} rotY={rotY} onRotY={setRotY}
              zoom={zoom3d} onZoom={setZoom3d} renderMode={renderMode3d} onRenderMode={setRenderMode3d}
              glyphPalette={glyphPalette3d} onGlyphPalette={setGlyphPalette3d}
            />
          )}
          {mode === "wordart" && (
            <WordArtDockFolder
              size={waSize} onSize={setWaSize} depth={waDepth} onDepth={setWaDepth}
              turn={waTurn} onTurn={setWaTurn} tilt={waTilt} onTilt={setWaTilt}
              renderMode={renderModeWa} onRenderMode={setRenderModeWa}
              glyphPalette={glyphPaletteWa} onGlyphPalette={setGlyphPaletteWa}
            />
          )}
          {mode === "scene" && (
            <SceneDockFolder
              scene={scene}
              rotX={sceneRotX} onRotX={setSceneRotX}
              rotY={sceneRotY} onRotY={setSceneRotY}
              zoom={sceneZoom} onZoom={setSceneZoom}
              renderMode={renderModeScene} onRenderMode={setRenderModeScene}
              glyphPalette={glyphPaletteScene} onGlyphPalette={setGlyphPaletteScene}
              onTransform={updateSceneTransform}
              onPrimitive={updateScenePrimitive}
              onWordArt={updateSceneWordArt}
            />
          )}
          {!webSerialSupported && (
            <p className="dn-note dn-note--error">
              Bluetooth printing needs a browser with Web Serial support. You can save the image and print it with the <code>inkless</code> CLI.
            </p>
          )}
          <div className="pm-log" ref={logRef}>
            {log.map((line) => (
              <span key={line.id} className="pm-log__line" data-kind={line.kind || undefined}>{line.text}</span>
            ))}
          </div>
        </Dock>
      </PrintBody>

      <PrintTray id="pm-presets-panel" label="Gallery" open={mobilePanel === "presets"}>
        {stickerTiles.map((t) => (
          <button key={t.id} type="button" className="synth-tile" onClick={() => applySticker(t)} title={`Load "${t.label}" into the app`}>
            <span className="synth-tile-scene"><pre className="pm-tile-ascii">{t.art}</pre></span>
            <span className="synth-tile-label">{t.label}</span>
          </button>
        ))}
        {shapeTiles.map((t) => (
          <button key={t.id} type="button" className="synth-tile" onClick={() => applyShapeTile(t.id)} title={`Render "${t.label}" in 3D mode`}>
            {/* Static, compile-time-rendered glyphcss markup — trusted, not user input. */}
            <span className="synth-tile-scene" dangerouslySetInnerHTML={{ __html: t.html }} />
            <span className="synth-tile-label">{t.label}</span>
          </button>
        ))}
      </PrintTray>

      <PrintMobileTabs label="inkless panels" items={[
        { id: "rail", label: "Source", controls: "pm-rail-panel", expanded: mobilePanel === "rail", onClick: () => setMobilePanel((c) => c === "rail" ? null : "rail") },
        { id: "controls", label: "Controls", controls: "pm-controls-panel", expanded: mobilePanel === "controls", onClick: () => setMobilePanel((c) => c === "controls" ? null : "controls") },
        { id: "presets", label: "Gallery", controls: "pm-presets-panel", expanded: mobilePanel === "presets", onClick: () => setMobilePanel((c) => c === "presets" ? null : "presets") },
      ]} />
    </PrintShell>
  );
}
