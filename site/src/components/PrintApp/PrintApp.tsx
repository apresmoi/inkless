import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { Printer, isWebBluetoothSupported } from "../../lib/printer.js";
import { takePendingPreset } from "../../lib/preset-transfer.js";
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
import { PaperStage, type ZoomMode, type PaperOrbitHandlers } from "./PaperStage";
import { loadStickerTiles, useShapeTiles, type StickerTile } from "./galleryTray";

// pm290's workbench: a left rail for SOURCE configuration (mode switcher +
// per-mode fields), a center stage whose ONLY visible surface is the true
// 1:1-dot paper preview (the 3D/WordArt glyphcss scenes are hidden RASTER
// ENGINES, not a second view — see ThreeDMode.tsx/WordArtMode.tsx's
// `.pm-engine`), a floating right Dock for print settings + the primary
// Connect/Print actions, and a footer gallery of one-click presets.
// Structure is ported from the reference site's SynthWorkbench (rail/main/
// dock/tray via PrintShell.tsx, itself a straight port of
// InstrumentWorkbench.tsx) — see AGENTS.md's "Step 1/2" instructions this
// rebuild follows.

type Mode = "3d" | "image" | "wordart";
type LogKind = "" | "ok" | "error";
interface LogLine { readonly id: number; readonly text: string; readonly kind: LogKind }

let logId = 0;

const THREE_D_SHAPES_DEFAULT: GlyphGeometryName = "cube";

function ModeSwitch({ mode, onMode }: { readonly mode: Mode; readonly onMode: (m: Mode) => void }) {
  const items: { id: Mode; label: string }[] = [
    { id: "3d", label: "3D" },
    { id: "image", label: "Image" },
    { id: "wordart", label: "WordArt" },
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

  const grayRef = useRef<Float32Array | null>(null);
  const bitsRef = useRef<Uint8Array | null>(null);
  const dimsRef = useRef({ width: 0, height: 0 });
  // The ORIGINAL decoded bitmap for Image mode — kept so every adjustment
  // (rotate/scale/brightness/contrast/gamma/tint/invert) re-derives from the
  // untouched source instead of compounding on an already-adjusted canvas.
  const bitmapRef = useRef<ImageBitmap | HTMLImageElement | null>(null);

  // ── Mode + source state ───────────────────────────────────────────────
  const [mode, setMode] = useState<Mode>("3d");
  const [fileLabel, setFileLabel] = useState("no image chosen");
  const [dims, setDims] = useState({ width: PRINT_WIDTH, height: 0 });
  const [hasSource, setHasSource] = useState(false);
  const [liveStageHost, setLiveStageHost] = useState<HTMLElement | null>(null);

  // ── Print settings (shared across all three modes) ──────────────────────
  const [ditherMethod, setDitherMethod] = useState<DitherMethod>("threshold");
  const [threshold, setThreshold] = useState(128);
  const [density, setDensity] = useState(10);
  const [invert, setInvert] = useState(false);
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");

  // ── Image mode adjustments (Step 3) ──────────────────────────────────────
  const [imageAdjustments, setImageAdjustmentsState] = useState<ImageAdjustments>(DEFAULT_IMAGE_ADJUSTMENTS);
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

  // ── Connection / job state (unchanged pipeline) ──────────────────────────
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [printing, setPrinting] = useState(false);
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
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [log]);

  // ── The shared raster pipeline: gray buffer -> dither -> (invert) -> preview ──
  const redither = useCallback((level: number, method: DitherMethod, invertOn: boolean) => {
    const gray = grayRef.current;
    const canvas = previewCanvasRef.current;
    if (!gray || !canvas) return;
    const { width, height } = dimsRef.current;
    let bits = ditherBits(gray, width, height, method, level);
    if (invertOn) bits = invertDitherBits(bits);
    bitsRef.current = bits;
    renderBitsPreview(bits, width, height, canvas);
    setDims({ width, height });
    setHasSource(true);
    setPrintable(!!bits && printerRef.current!.connected);
  }, []);

  // Image mode's FULL pipeline: redraw the ORIGINAL bitmap with rotate/scale,
  // re-derive grayscale with the current tint weights, then run brightness/
  // contrast/gamma/invert (raster.js's adjustGray, in that fixed order) —
  // everything before the shared dither step above. Re-run on every
  // adjustment change (see the effect below); a no-op when no image is
  // loaded yet.
  const runImagePipeline = useCallback((adj: ImageAdjustments) => {
    const bitmap = bitmapRef.current;
    const source = sourceCanvasRef.current;
    if (!bitmap || !source) return;
    const dimsResult = drawAdjustedToWidth(bitmap, source, {
      width: PRINT_WIDTH,
      rotate: adj.rotate,
      scalePercent: adj.scalePercent,
    });
    dimsRef.current = dimsResult;
    const weights = {
      r: DEFAULT_LUMA_WEIGHTS.r * adj.tintR,
      g: DEFAULT_LUMA_WEIGHTS.g * adj.tintG,
      b: DEFAULT_LUMA_WEIGHTS.b * adj.tintB,
    };
    const rawGray = getGrayscale(source, weights);
    grayRef.current = adjustGray(rawGray, {
      brightness: adj.brightness,
      contrast: adj.contrast,
      gamma: adj.gamma,
      invert: adj.invert,
    });
    redither(threshold, ditherMethod, invert);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threshold, ditherMethod, invert, redither]);

  // Re-run the full pipeline whenever an adjustment changes (brightness,
  // rotate, tint, …) — a no-op via runImagePipeline's own bitmapRef guard
  // until an image is actually loaded, including on mount at the defaults.
  useEffect(() => {
    runImagePipeline(imageAdjustments);
  }, [imageAdjustments, runImagePipeline]);

  // Entering Image mode with no image chosen yet must show the big
  // click/drop target (Step 3), not whatever raster a DIFFERENT mode left
  // on the paper — hasSource is shared across all three modes (it just
  // means "the paper has real content"), so switching TO image mode has to
  // explicitly reset it when there is no image behind it yet. Re-entering
  // Image mode after already choosing one (bitmapRef still set) is
  // untouched — the user's image stays exactly as they left it.
  useEffect(() => {
    if (mode === "image" && !bitmapRef.current) {
      setHasSource(false);
      setDims({ width: PRINT_WIDTH, height: 0 });
      bitsRef.current = null;
      setPrintable(false);
    }
  }, [mode]);

  const handleFile = useCallback(async (file: File | undefined | null) => {
    if (!file || !file.type.startsWith("image/")) {
      appendLog(`not an image: ${file?.name ?? "unknown"}`, "error");
      return;
    }
    try {
      setFileLabel(`loading ${file.name}…`);
      const bitmap = await loadImageBitmap(file);
      bitmapRef.current = bitmap;
      runImagePipeline(imageAdjustments);
      setFileLabel(file.name);
      appendLog(`loaded ${file.name}`, "ok");
    } catch (err) {
      appendLog(`failed to load image: ${(err as Error).message}`, "error");
      setFileLabel("no image chosen");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appendLog, runImagePipeline]);

  // Feeds a rendered ASCII string (a gallery sticker, or the live 3D/WordArt
  // engine's own `<pre>`) through the SAME redither step Image mode's
  // pipeline ends with — this is what makes the paper preview the actual
  // raster pipeline output for every mode, not a second implementation of
  // it. GLYPHCSS_CELL_ASPECT corrects for glyphcss's own tall-cell grid
  // convention (see raster.js's renderAsciiArt doc — the wordart
  // thin-strip diagnosis): every art string reaching this function was
  // rendered BY glyphcss (stickers included — they were baked from the
  // same renderer), so it always applies here, never the square-cell
  // default.
  const loadAsciiIntoStage = useCallback((art: string) => {
    const source = sourceCanvasRef.current;
    if (!source) return;
    const dimsResult = renderAsciiArt(art, source, PRINT_WIDTH, GLYPHCSS_CELL_ASPECT);
    dimsRef.current = dimsResult;
    grayRef.current = getGrayscale(source);
    redither(threshold, ditherMethod, invert);
  }, [threshold, ditherMethod, invert, redither]);

  useGlyphOutputSync(mode !== "image" ? liveStageHost : null, loadAsciiIntoStage);

  // A gallery card's ASCII art can also arrive via a page navigation from
  // /gallery/ (sessionStorage handoff — lib/preset-transfer.js), same as before.
  useEffect(() => {
    const art = takePendingPreset();
    if (!art) return;
    setMode("image");
    setFileLabel("loaded from gallery");
    loadAsciiIntoStage(art);
    appendLog("loaded preset from gallery", "ok");
    // Mount-only: this consumes a one-shot sessionStorage handoff.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dither method / threshold changes re-dither the ALREADY-adjusted gray
  // buffer (grayRef.current) directly — cheap, and correct for every mode:
  // Image mode's grayRef already reflects its adjustments (set by
  // runImagePipeline above), so redither alone is enough here, exactly like
  // 3D/WordArt/stickers.
  const onDitherChange = useCallback((method: DitherMethod) => {
    setDitherMethod(method);
    redither(threshold, method, invert);
  }, [threshold, invert, redither]);

  const onThresholdChange = useCallback((level: number) => {
    setThreshold(level);
    redither(level, ditherMethod, invert);
  }, [ditherMethod, invert, redither]);

  const onInvertChange = useCallback((next: boolean) => {
    setInvert(next);
    redither(threshold, ditherMethod, next);
  }, [threshold, ditherMethod, redither]);

  const onConnect = useCallback(async () => {
    setConnecting(true);
    setStatus({ text: "connecting…", kind: "" });
    try {
      await printerRef.current!.connect((msg: string) => appendLog(msg));
      setStatus({ text: "connected", kind: "ok" });
      setConnected(true);
    } catch (err) {
      setStatus({ text: "not connected", kind: "error" });
      appendLog(`connect failed: ${(err as Error).message}`, "error");
    } finally {
      setConnecting(false);
      setPrintable(!!bitsRef.current && printerRef.current!.connected);
    }
  }, [appendLog]);

  const onPrint = useCallback(async () => {
    const bits = bitsRef.current;
    if (!bits) return;
    setPrinting(true);
    try {
      const { width, height } = dimsRef.current;
      const packed = packRowsMsb(bits, width, height);
      const inverted = invertBits(packed);
      const job = buildJob({ heightDots: height, packedBytes: inverted, density, sanitize: true });
      const ok = await printerRef.current!.print(job, (msg: string) => appendLog(msg));
      setStatus({ text: ok ? "printed" : "connected", kind: ok ? "ok" : "" });
    } catch (err) {
      appendLog(`print failed: ${(err as Error).message}`, "error");
      setStatus({ text: "connected", kind: "" });
    } finally {
      setPrinting(false);
      setPrintable(!!bitsRef.current && printerRef.current!.connected);
    }
  }, [appendLog, density]);

  // ── Footer gallery: pregenerated stickers + 3D primitives ────────────────
  const stickerTiles = useMemo(() => loadStickerTiles(), []);
  const shapeTiles = useShapeTiles();

  const applySticker = useCallback((tile: StickerTile) => {
    setMode("image");
    setFileLabel(`gallery: ${tile.label}`);
    loadAsciiIntoStage(tile.art);
    appendLog(`loaded gallery sticker "${tile.label}"`, "ok");
    setMobilePanel(null);
  }, [loadAsciiIntoStage, appendLog]);

  const applyShapeTile = useCallback((id: GlyphGeometryName) => {
    setMode("3d");
    setShape(id);
    setMobilePanel(null);
  }, []);

  // ── Full-stage drag & drop (Step 3: drop anywhere on the stage) ──────────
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
    setMode("image");
    void handleFile(file);
  }, [handleFile]);

  // ── Paper-surface orbit (Step 2: the paper is the only render surface, so
  // dragging it — not the now-hidden engine — orbits the 3D camera / rotates
  // the word-art mesh). Wheel zoom only means anything for 3D (WordArt has
  // no independent zoom control — it auto-fits, see WordArtMode.tsx).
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
    if (mode !== "3d") return;
    const factor = Math.pow(0.95, e.deltaY * 0.02);
    setZoom3d((z) => Math.max(10, Math.min(180, z * factor)));
  }, [mode]);

  const orbit: PaperOrbitHandlers | undefined = mode === "3d" || mode === "wordart"
    ? { onPointerDown: onPaperPointerDown, onPointerMove: onPaperPointerMove, onPointerUp: onPaperPointerUp, onWheel: mode === "3d" ? onPaperWheel : undefined }
    : undefined;

  const webBluetoothSupported = isWebBluetoothSupported();

  return (
    <PrintShell>
      <PrintBody>
        <PrintRail id="pm-rail-panel" title="Source" open={mobilePanel === "rail"}>
          <ModeSwitch mode={mode} onMode={setMode} />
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
                <button type="button" className="btn secondary" disabled={connecting || !webBluetoothSupported} onClick={onConnect}>
                  {connected ? "reconnect" : "connect"}
                </button>
                <button type="button" className="btn accent" disabled={printing || !printable} onClick={onPrint}>
                  print
                </button>
              </div>
            </div>
          }
        >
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
          {!webBluetoothSupported && (
            <p className="dn-note dn-note--error">
              Web Bluetooth isn't available in this browser — use the <code>pm290</code> CLI instead.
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

      <PrintMobileTabs label="pm290 panels" items={[
        { id: "rail", label: "Source", controls: "pm-rail-panel", expanded: mobilePanel === "rail", onClick: () => setMobilePanel((c) => c === "rail" ? null : "rail") },
        { id: "controls", label: "Controls", controls: "pm-controls-panel", expanded: mobilePanel === "controls", onClick: () => setMobilePanel((c) => c === "controls" ? null : "controls") },
        { id: "presets", label: "Gallery", controls: "pm-presets-panel", expanded: mobilePanel === "presets", onClick: () => setMobilePanel((c) => c === "presets" ? null : "presets") },
      ]} />
    </PrintShell>
  );
}
