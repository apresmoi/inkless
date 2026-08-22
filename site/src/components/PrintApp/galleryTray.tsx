import { useMemo } from "react";
import { compileScene, createGlyphOrthographicCamera } from "glyphcss";
import { resolveGeometry } from "@glyphcss/core";
import type { GlyphGeometryName } from "@glyphcss/core";
import { THREE_D_SHAPES } from "./ThreeDMode";

const stickerModules = import.meta.glob("../../data/stickers/*.txt", {
  eager: true,
  query: "?raw",
  import: "default",
}) as Record<string, string>;

const STICKER_LABELS: Record<string, string> = {
  cube: "Cube",
  "cube-wire": "Cube (wireframe)",
  icosahedron: "Icosahedron",
  "icosa-ink": "Icosahedron (ink)",
  sphere: "Sphere",
  cone: "Cone",
  torus: "Torus",
};
const STICKER_ORDER = ["cube", "cube-wire", "icosahedron", "icosa-ink", "sphere", "cone", "torus"];

export interface StickerTile {
  readonly kind: "sticker";
  readonly id: string;
  readonly label: string;
  readonly art: string;
}
export interface ShapeTile {
  readonly kind: "shape";
  readonly id: GlyphGeometryName;
  readonly label: string;
  readonly html: string;
}
export type GalleryTile = StickerTile | ShapeTile;

/** Static build-time-glob'd stickers, same source `gallery.astro` reads from. */
export function loadStickerTiles(): StickerTile[] {
  return STICKER_ORDER.map((slug) => {
    const entry = Object.entries(stickerModules).find(([path]) => path.endsWith(`/${slug}.txt`));
    if (!entry) throw new Error(`gallery tray: missing sticker art for "${slug}"`);
    return { kind: "sticker", id: slug, label: STICKER_LABELS[slug] ?? slug, art: entry[1].replace(/\s+$/, "") };
  });
}

/**
 * Static (compile-time-pure) `<pre>` thumbnails for each 3D primitive, one
 * `compileScene` call per shape at mount — cheap (tiny 18x14 grid, no DOM,
 * no camera drag) and never re-runs, unlike the live 3D/WordArt stage.
 */
export function useShapeTiles(): ShapeTile[] {
  return useMemo(() => THREE_D_SHAPES.map((s) => {
    const camera = createGlyphOrthographicCamera({ rotX: 26, rotY: -34, zoom: 36 });
    const result = compileScene({
      polygons: resolveGeometry(s.id, { size: 1 }),
      camera,
      cols: 18,
      rows: 14,
      mode: "solid",
      useColors: false,
      autoCenter: true,
    });
    return { kind: "shape", id: s.id, label: s.label, html: result.html };
  }), []);
}
