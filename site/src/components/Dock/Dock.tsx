import React, { useRef, type ReactNode } from "react";
import { useGui } from "./primitives";
import { DockGuiContext } from "./slots";

export interface DockProps {
  children?: ReactNode;
  loading?: boolean;
  loadError?: string | null;
  /** Extra class on the panel root (e.g. `is-mobile-open` for the mobile drawer). */
  className?: string;
  id?: string;
  /**
   * Plain (non-lil-gui) content rendered ABOVE the lil-gui host — inkless's
   * addition to the reference Dock (website/src/components/Dock/Dock.tsx),
   * which has no such slot because none of its consumers need one. lil-gui
   * folder rows can't hold a badge + two full-width action buttons at the
   * visual weight Connect/Print need, and children passed the normal way
   * render AFTER the lil-gui host (see the `{children}` placement below) —
   * i.e. below the panel, not "prominent at the top" as required. `header`
   * is real DOM, not a portal, so it needs no lil-gui folder to live in.
   */
  header?: ReactNode;
}

/**
 * Container that owns the lil-gui instance and exposes it to `use*` primitive
 * hooks via context. Ported from the reference site's Dock/Dock.tsx (see that
 * file's own doc) with one addition: `header`.
 */
export function Dock({ children, loading, loadError, className, id, header }: DockProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const gui = useGui(hostRef, { closeFolders: true });
  return (
    <div className={`dn-floating-controls${className ? ` ${className}` : ""}`} id={id}>
      {header}
      <div className="dn-lil-gui-host" ref={hostRef} />
      <DockGuiContext.Provider value={gui}>
        {children}
      </DockGuiContext.Provider>
      {loading && <p className="dn-note">Loading model...</p>}
      {loadError && <p className="dn-note dn-note--error">{loadError}</p>}
    </div>
  );
}
