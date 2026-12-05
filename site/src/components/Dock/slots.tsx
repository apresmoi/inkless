/**
 * The lil-gui instance context. Trimmed from the reference site's
 * Dock/slots.tsx: that file also exports a folder-per-domain slot component
 * for GalleryWorkbench's much larger control surface (Model/Rendering/
 * Effects/Animation/Camera/Lighting/Shadow). inkless's dock only needs the
 * context plumbing — its folders (print settings, per-mode view controls)
 * are small enough to build directly with the primitives in ./primitives.
 */
import { createContext, useContext } from "react";
import type { GUI } from "lil-gui";

export const DockGuiContext = createContext<GUI | null>(null);

export function useDockGui(): GUI | null {
  return useContext(DockGuiContext);
}
