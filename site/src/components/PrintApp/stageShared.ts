// Feed glyphcss output into the same one-bit raster pipeline as images.
import { useEffect } from "react";

/**
 * Watches `container` for glyphcss's own `<pre class="glyph-output">`
 * mutations (camera orbit, param change, mesh swap) and calls `onArt` with
 * the freshly rendered text whenever it changes. Coalesced onto one rAF per
 * burst of mutations so a drag doesn't reraster every intermediate frame.
 */
export function useGlyphOutputSync(container: HTMLElement | null, onArt: (art: string) => void): void {
  useEffect(() => {
    if (!container) return;
    let raf = 0;
    let last: string | undefined;
    const sync = (): void => {
      raf = 0;
      const pre = container.querySelector("pre.glyph-output");
      const text = pre ? pre.textContent ?? "" : "";
      if (text !== last) {
        last = text;
        onArt(text);
      }
    };
    const schedule = (): void => {
      if (!raf) raf = requestAnimationFrame(sync);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(container, { subtree: true, childList: true, characterData: true });
    schedule();
    return () => {
      observer.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [container, onArt]);
}

export type PmRenderMode = "solid" | "wireframe" | "voxel" | "ink";

export const RENDER_MODE_OPTIONS: Record<string, PmRenderMode> = {
  Solid: "solid",
  Ink: "ink",
  Wireframe: "wireframe",
  Voxel: "voxel",
};

// A curated subset of packages/glyphcss/src/render/ramps.ts's named palettes —
// the ones that read as meaningfully different ink densities on a 1-bit
// thermal print (e.g. "solid" fills every covered cell, "dots"/"stars" stay
// sparse), rather than the full internal list (some of which only vary in
// on-screen glyph SHAPE, not print density).
export const GLYPH_RAMP_OPTIONS: Record<string, string> = {
  Default: "default",
  ASCII: "ascii",
  Detail: "detail",
  Dots: "dots",
  Lines: "lines",
  Blocks: "blocks",
  Solid: "solid",
  Stars: "stars",
  Binary: "binary",
  Hex: "hex",
};
