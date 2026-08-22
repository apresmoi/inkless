import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GlyphMesh, GlyphOrthographicCamera, GlyphScene } from "@glyphcss/react";
import type { Polygon } from "@glyphcss/core";
import { recenterPolygons } from "@glyphcss/core";
import { composeText, listGoogleFonts, loadGoogleFont } from "@glyphcss/fonts";
import type { FontEntry, ParsedFont } from "@glyphcss/fonts";
import { useDockGui } from "../Dock/slots";
import { useFolder, useOption, useSlider } from "../Dock/primitives";
import { GLYPH_RAMP_OPTIONS, RENDER_MODE_OPTIONS, type PmRenderMode } from "./stageShared";

// Fontsource-backed default (open CORS, works on a standalone deployed
// origin including a future CodePen-style export) — same entry
// WordArtWorkbench.tsx pins so the mesh can compose before the network
// catalog fetch (below) resolves.
const ROBOTO_FONT_ENTRY: FontEntry = {
  id: "roboto",
  family: "Roboto",
  weights: [100, 200, 300, 400, 500, 600, 700, 800, 900],
  styles: ["normal", "italic"],
  subsets: ["latin"],
  defSubset: "latin",
  category: "sans-serif",
  type: "google",
};

export interface WordArtFontState {
  readonly entry: FontEntry;
  readonly font: ParsedFont | null;
  readonly catalog: FontEntry[];
  readonly status: string;
  readonly pickFamily: (family: string) => void;
}

/** Loads the active Google font (ttf, parsed) and the searchable family catalog. */
export function useWordArtFont(): WordArtFontState {
  const [entry, setEntry] = useState<FontEntry>(ROBOTO_FONT_ENTRY);
  const [font, setFont] = useState<ParsedFont | null>(null);
  const [catalog, setCatalog] = useState<FontEntry[]>([]);
  const [status, setStatus] = useState("");
  const genRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const gen = ++genRef.current;
    setStatus(`loading ${entry.family}…`);
    loadGoogleFont(entry)
      .then((parsed) => {
        if (cancelled || genRef.current !== gen) return;
        setFont(parsed);
        setStatus("");
      })
      .catch((err: unknown) => {
        if (cancelled || genRef.current !== gen) return;
        setStatus(`failed to load ${entry.family}: ${(err as Error).message}`);
      });
    return () => { cancelled = true; };
  }, [entry]);

  useEffect(() => {
    let cancelled = false;
    listGoogleFonts()
      .then((list) => { if (!cancelled) setCatalog(list); })
      .catch(() => { /* catalog is a search convenience — Roboto still works without it */ });
    return () => { cancelled = true; };
  }, []);

  const pickFamily = useCallback((family: string) => {
    const wanted = family.trim().toLowerCase();
    if (!wanted) return;
    if (wanted === entry.family.toLowerCase()) return;
    const match = catalog.find((f) => f.family.toLowerCase() === wanted);
    if (match) setEntry(match);
    else if (wanted === "roboto") setEntry(ROBOTO_FONT_ENTRY);
  }, [catalog, entry.family]);

  return { entry, font, catalog, status, pickFamily };
}

export function WordArtRail({ text, onText, familyInput, onFamilyInput, onCommitFamily, catalog, status }: {
  readonly text: string;
  readonly onText: (v: string) => void;
  readonly familyInput: string;
  readonly onFamilyInput: (v: string) => void;
  readonly onCommitFamily: () => void;
  readonly catalog: FontEntry[];
  readonly status: string;
}) {
  return (
    <div className="pm-field-group">
      <label className="pm-field">
        <span>Text</span>
        <textarea
          className="pm-textarea"
          rows={3}
          value={text}
          onChange={(e) => onText(e.target.value)}
          spellCheck={false}
        />
      </label>
      <label className="pm-field">
        <span>Google font</span>
        <input
          className="pm-input"
          list="pm-font-catalog"
          value={familyInput}
          onChange={(e) => onFamilyInput(e.target.value)}
          onBlur={onCommitFamily}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onCommitFamily(); } }}
          placeholder="Roboto"
        />
        <datalist id="pm-font-catalog">
          {catalog.slice(0, 300).map((f) => <option key={f.id} value={f.family} />)}
        </datalist>
      </label>
      {status && <p className="pm-hint">{status}</p>}
    </div>
  );
}

export interface WordArtState {
  readonly size: number;
  readonly depth: number;
  readonly turn: number;
  readonly tilt: number;
  readonly renderMode: PmRenderMode;
  readonly glyphPalette: string;
}

function fitWordArtZoom(polygons: Polygon[], stageW: number, stageH: number): number {
  if (!polygons.length || stageW <= 0 || stageH <= 0) return 3;
  let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of polygons) for (const v of p.vertices) {
    if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
    if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
  }
  const width = Math.max(1, maxY - minY);
  const height = Math.max(1, maxZ - minZ);
  const fitW = (stageW * 0.72) / width;
  const fitH = (stageH * 0.68) / height;
  return Math.max(0.3, Math.min(12, Math.min(fitW, fitH)));
}

export interface WordArtStageProps extends WordArtState {
  readonly font: ParsedFont | null;
  readonly text: string;
  readonly containerRef: (el: HTMLDivElement | null) => void;
}

// The glyphcss scene is the RASTER ENGINE, not a view (user feedback: "one
// render surface, not two" — PaperStage.tsx is the ONLY visible preview now).
// The host is visually offscreen (.pm-engine — position:fixed, far off-canvas,
// NOT display:none, so it still lays out/paints and useGlyphOutputSync still
// sees its <pre> mutate) and has no pointer handlers of its own; drag now
// happens on the paper (PrintApp.tsx's onPaperPointerMove), which drives the
// SAME turn/tilt state this component's <GlyphMesh rotation> reads.
//
// Text mesh is Z-up (world Z = letter height, world Y = letter width — see
// AGENTS.md's @glyphcss/fonts section), so the camera needs `rotX={90}` for
// the vertical axis to read on screen; the MESH rotates (turn/tilt) rather
// than the camera, exactly mirroring WordArtWorkbench's own Stage.
export function WordArtStage({ font, text, size, depth, turn, tilt, renderMode, glyphPalette, containerRef }: WordArtStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(3);

  const polygons = useMemo(() => {
    if (!font || !text.trim()) return [];
    return recenterPolygons(composeText(font, text, {
      size,
      depth,
      profile: "flat",
      align: "center",
      faces: { front: { color: "#ffd23f" }, sides: { color: "#7c4a12" } },
    }));
  }, [font, text, size, depth]);

  // .pm-engine is a FIXED-size offscreen box (print-app.css), not a
  // viewport-sized visible panel, so — unlike the old visible live-stage —
  // its dimensions never change on their own; a plain measure-on-content-
  // change effect replaces the old ResizeObserver.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setZoom(fitWordArtZoom(polygons, rect.width, rect.height));
  }, [polygons]);

  const setRefs = (el: HTMLDivElement | null) => {
    stageRef.current = el;
    containerRef(el);
  };

  return (
    <div className="pm-engine" ref={setRefs} aria-hidden="true">
      <GlyphOrthographicCamera rotX={90} rotY={0} zoom={zoom}>
        <GlyphScene
          autoSize
          mode={renderMode}
          glyphPalette={glyphPalette}
          style={{ width: "100%", height: "100%" }}
          directionalLight={{ direction: [0.5, 0.75, 0.5], intensity: 1 }}
          ambientLight={{ intensity: 0.45 }}
        >
          {polygons.length > 0 && <GlyphMesh polygons={polygons} rotation={[0, tilt, turn]} />}
        </GlyphScene>
      </GlyphOrthographicCamera>
    </div>
  );
}

export function WordArtDockFolder({ size, onSize, depth, onDepth, turn, onTurn, tilt, onTilt, renderMode, onRenderMode, glyphPalette, onGlyphPalette }: WordArtState & {
  readonly onSize: (v: number) => void;
  readonly onDepth: (v: number) => void;
  readonly onTurn: (v: number) => void;
  readonly onTilt: (v: number) => void;
  readonly onRenderMode: (v: PmRenderMode) => void;
  readonly onGlyphPalette: (v: string) => void;
}): null {
  const gui = useDockGui();
  const folder = useFolder(gui, "Style");
  useSlider(folder, "Size", { min: 40, max: 260, step: 2 }, size, onSize);
  useSlider(folder, "Depth", { min: 0, max: 80, step: 1 }, depth, onDepth);
  useSlider(folder, "Turn", { min: -180, max: 180, step: 1 }, turn, onTurn);
  useSlider(folder, "Tilt", { min: -85, max: 85, step: 1 }, tilt, onTilt);
  useOption(folder, "Render", RENDER_MODE_OPTIONS, renderMode, onRenderMode);
  useOption(folder, "Glyph Ramp", GLYPH_RAMP_OPTIONS, glyphPalette, onGlyphPalette);
  return null;
}
