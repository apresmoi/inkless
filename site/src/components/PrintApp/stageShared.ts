// Shared between the 3D and WordArt modes: both render a live glyphcss scene
// (for orbit/type authoring) whose rendered `<pre class="glyph-output">` is
// then fed into the SAME raster pipeline image mode uses (renderAsciiArt ->
// getGrayscale -> ditherBits), so the paper preview is always the actual
// pipeline output, never a second implementation of it (see AGENTS.md /
// Step 3's "not a CSS approximation" requirement).
import { useEffect, useRef } from "react";

/**
 * Watches `container` for glyphcss's own `<pre class="glyph-output">`
 * mutations (camera orbit, param change, mesh swap) and calls `onArt` with
 * the freshly rendered text whenever it changes. Coalesced onto one rAF per
 * burst of mutations so a drag doesn't reraster every intermediate frame.
 */
export function useGlyphOutputSync(container: HTMLElement | null, onArt: (art: string) => void): void {
  const onArtRef = useRef(onArt);
  onArtRef.current = onArt;

  useEffect(() => {
    if (!container) return;
    let raf = 0;
    let last = "";
    const sync = (): void => {
      raf = 0;
      const pre = container.querySelector("pre.glyph-output");
      const text = pre ? pre.textContent ?? "" : "";
      if (text && text !== last) {
        last = text;
        onArtRef.current(text);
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
  }, [container]);
}

// The published glyphcss@0.1.2 (the version this standalone site is pinned
// to — see AGENTS.md "Use the PUBLISHED packages") predates the "ink" render
// mode: its RenderMode type/runtime only knows wireframe/solid/voxel. pm290
// tracks the published surface, not the monorepo's unreleased head, so this
// intentionally omits "ink" until a release ships it.
export type PmRenderMode = "solid" | "wireframe" | "voxel";

export const RENDER_MODE_OPTIONS: Record<string, PmRenderMode> = {
  Solid: "solid",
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
