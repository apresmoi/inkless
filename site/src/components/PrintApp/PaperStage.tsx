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
 * cap (shrink-only), this also scales a SMALL raster (e.g. a 16-row word-art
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

/**
 * The paper: a true 1:1-dot preview of the ACTUAL 1-bit raster the print
 * pipeline will send (the canvas here IS `renderBitsPreview`'s output — see
 * PrintApp.tsx's `redither` — never a CSS approximation of it), bounded and
 * set against a darker surrounding stage so the sticker edge reads. Always
 * mounted (never conditionally unmounted) so `canvasRef` is stable for
 * `redither` to draw into before any source has loaded.
 */
export function PaperStage({ canvasRef, hasSource, width, height, zoomMode, onZoomMode, fullHeight }: {
  readonly canvasRef: Ref<HTMLCanvasElement>;
  readonly hasSource: boolean;
  readonly width: number;
  readonly height: number;
  readonly zoomMode: ZoomMode;
  readonly onZoomMode: (mode: ZoomMode) => void;
  /** Image mode has no live authoring view above it — let the paper fill the stage. */
  readonly fullHeight?: boolean;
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
            ? <span>{width} × {height} dots · {mm} mm · {rows} rows (~{printSeconds}s, {BYTES_PER_ROW}B/row)</span>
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
      </div>
      <div className="pm-paper-scroll" ref={scrollRef}>
        <div className={`pm-paper${hasSource ? "" : " pm-paper--empty"}`}>
          <canvas
            ref={canvasRef}
            className="pm-paper-canvas"
            style={{ ...canvasStyle, visibility: hasSource ? "visible" : "hidden" }}
          />
          {!hasSource && (
            <div className="pm-paper-empty">
              <span>no source loaded</span>
              <span className="pm-paper-empty__hint">drop an image, pick a shape, or type some word art</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
