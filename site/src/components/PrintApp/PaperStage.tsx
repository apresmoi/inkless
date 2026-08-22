import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";
import { ROW_PACE_MS } from "../../lib/printer.js";
import { BYTES_PER_ROW, PRINT_WIDTH } from "../../lib/raster.js";

export type ZoomMode = "fit" | "100" | "200";

const ZOOM_LABELS: { readonly id: ZoomMode; readonly label: string }[] = [
  { id: "fit", label: "Fit" },
  { id: "100", label: "100%" },
  { id: "200", label: "200%" },
];

// The 1.25rem padding .pm-paper-scroll declares on every side (print-app.css),
// subtracted from the container box before fitting so the paper never
// touches the scroll region's own edge.
const SCROLL_PADDING_PX = 40;

/**
 * "Fit" scale factor: MIN(availW/rasterW, availH/rasterH), like `object-fit:
 * contain` — a `<canvas>` has no such CSS keyword of its own, so this is
 * computed from a ResizeObserver on the scroll container and applied as an
 * explicit pixel width/height. Unlike a plain CSS `max-width/max-height`
 * cap (shrink-only), this also scales a SMALL raster (e.g. a short word-art
 * banner) UP to fill the available preview area — without it, a short raster
 * would render as an unreadable speck even though there's ample room.
 */
function useFitScale(containerRef: React.RefObject<HTMLElement | null>, rasterW: number, rasterH: number, active: boolean): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    if (!active) return;
    const el = containerRef.current;
    if (!el) return;
    const compute = (): void => {
      const rect = el.getBoundingClientRect();
      const availW = Math.max(1, rect.width - SCROLL_PADDING_PX);
      const availH = Math.max(1, rect.height - SCROLL_PADDING_PX);
      const w = Math.max(1, rasterW);
      const h = Math.max(1, rasterH);
      const next = Math.min(availW / w, availH / h);
      setScale(Number.isFinite(next) && next > 0 ? next : 1);
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, rasterW, rasterH, active]);
  return scale;
}

export interface PaperOrbitHandlers {
  readonly onPointerDown: (e: React.PointerEvent) => void;
  readonly onPointerMove: (e: React.PointerEvent) => void;
  readonly onPointerUp: (e: React.PointerEvent) => void;
  readonly onWheel?: (e: React.WheelEvent) => void;
}

export interface PaperChooseFile {
  readonly onFile: (file: File) => void;
  readonly label: string;
}

/**
 * The paper: the ONLY visible render surface (user feedback: "one render
 * surface, not two" — the 3D/WordArt glyphcss scenes are now hidden engines,
 * see ThreeDMode.tsx/WordArtMode.tsx's `.pm-engine`). This canvas is a true
 * 1:1-dot preview of the ACTUAL 1-bit raster the print pipeline will send
 * (it IS `renderBitsPreview`'s output — see PrintApp.tsx's `redither` —
 * never a CSS approximation of it), bounded by an explicit page-limit frame
 * and set against a darker surrounding stage so the sticker edge always
 * reads. Always mounted (never conditionally unmounted) so `canvasRef` is
 * stable for `redither` to draw into before any source has loaded.
 *
 * `orbit`, when provided (3D/WordArt), wires pointer/wheel interaction on
 * the preview itself — dragging THE PAPER orbits the camera/mesh, since the
 * engine that used to carry these handlers is no longer visible or
 * interactive. `chooseFile`, when provided (Image mode, no source yet),
 * turns the empty-state placeholder into a real click-to-choose target —
 * Step 3's "must happen from the middle of the stage" requirement.
 */
export function PaperStage({ canvasRef, hasSource, width, height, zoomMode, onZoomMode, fullHeight, orbit, chooseFile, sourceLabel }: {
  readonly canvasRef: Ref<HTMLCanvasElement>;
  readonly hasSource: boolean;
  readonly width: number;
  readonly height: number;
  readonly zoomMode: ZoomMode;
  readonly onZoomMode: (mode: ZoomMode) => void;
  /** Image mode has no live authoring view above it — let the paper fill the stage. */
  readonly fullHeight?: boolean;
  readonly orbit?: PaperOrbitHandlers;
  readonly chooseFile?: PaperChooseFile;
  /** Loaded file name (Image mode), shown in the readout alongside the raster stats. */
  readonly sourceLabel?: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fitScale = useFitScale(scrollRef, width, height || 1, zoomMode === "fit");
  const mm = (height / 8).toFixed(1);
  const rows = height;
  const printSeconds = ((rows * ROW_PACE_MS) / 1000).toFixed(1);

  const scale = zoomMode === "100" ? 1 : zoomMode === "200" ? 2 : fitScale;
  const canvasStyle: React.CSSProperties = { width: `${width * scale}px`, height: `${height * scale}px` };

  return (
    <div className={`pm-paper-wrap${fullHeight ? " pm-paper-wrap--full" : ""}`}>
      {/* Both left-anchored (not space-between) — the floating right-side Dock
          (gallery-workbench.css's `.dn-floating-controls`, z-index 20) can grow
          tall enough on a short viewport to overlap the toolbar's right edge;
          keeping every clickable control on the LEFT keeps it out of that
          footprint entirely rather than fighting it with z-index alone (which
          is also bumped below as defense-in-depth — see .pm-paper-toolbar). */}
      <div className="pm-paper-toolbar">
        <div className="pm-paper-readout">
          {hasSource
            ? <span>{sourceLabel ? `${sourceLabel} · ` : ""}{width} × {height} dots · {mm} mm · {rows} rows (~{printSeconds}s, {BYTES_PER_ROW}B/row)</span>
            : <span>{PRINT_WIDTH} dots wide · 203 dpi · height is free</span>}
        </div>
        <div className="gx-toggle pm-zoom-toggle">
          {ZOOM_LABELS.map((z) => (
            <button
              key={z.id}
              type="button"
              className={`gx-toggle-btn gx-toggle-text${zoomMode === z.id ? " is-active" : ""}`}
              onClick={() => onZoomMode(z.id)}
              title={`Zoom ${z.label} — display only, never changes the 384-dot raster`}
            >
              {z.label}
            </button>
          ))}
        </div>
        {orbit && <span className="pm-paper-orbit-hint">drag to orbit · scroll to zoom</span>}
      </div>
      <div
        className={`pm-paper-scroll${orbit ? " is-orbitable" : ""}`}
        ref={scrollRef}
        onPointerDown={orbit?.onPointerDown}
        onPointerMove={orbit?.onPointerMove}
        onPointerUp={orbit?.onPointerUp}
        onPointerCancel={orbit?.onPointerUp}
        onWheel={orbit?.onWheel}
      >
        {/* The page-limit frame — the exact 384-dot boundary AND the sticker's
            own edges are the SAME rectangle on this printer (no die-cut
            margin is modeled), so one dashed accent outline around the
            canvas communicates both: "this is the print area, full stop." */}
        <div className={`pm-paper${hasSource ? "" : " pm-paper--empty"}`}>
          <canvas
            ref={canvasRef}
            className="pm-paper-canvas"
            style={{ ...canvasStyle, visibility: hasSource ? "visible" : "hidden" }}
          />
          {!hasSource && chooseFile && (
            <label className="pm-paper-choose">
              <input
                type="file"
                accept="image/*"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) chooseFile.onFile(f); e.target.value = ""; }}
              />
              <span className="pm-paper-choose__icon" aria-hidden="true">＋</span>
              <span className="pm-paper-choose__label">Drop an image, or click to choose</span>
              <span className="pm-paper-choose__hint">{chooseFile.label}</span>
            </label>
          )}
          {!hasSource && !chooseFile && (
            <div className="pm-paper-empty">
              <span>no source loaded</span>
              <span className="pm-paper-empty__hint">pick a shape or type some word art</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
