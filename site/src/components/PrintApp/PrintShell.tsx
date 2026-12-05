import type { ReactNode, Ref } from "react";
import "../../styles/instrument-workbench.css";
import "../../styles/gallery-workbench.css";

// Layout primitives for the inkless app shell — a straight port of the
// reference site's InstrumentWorkbench.tsx (website/src/components/
// InstrumentWorkbench/InstrumentWorkbench.tsx), which SynthWorkbench and
// GenerativeWorkbench both compose against. Ported rather than imported
// because inkless is a standalone site (no monorepo aliases) — but the class
// names (`synth-shell`, `synth-body`, `synth-voices`, `synth-main`,
// `synth-viewport`, `synth-presets`, `dn-mobile-tabs`) are UNCHANGED, so
// instrument-workbench.css (copied verbatim into ../../styles/) styles this
// exactly like it styles /synth and /wordart: rail + stage + floating Dock
// in a horizontal band, footer preset strip below, mobile tab-bar drawers.

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

export function PrintShell({ children }: { readonly children: ReactNode }) {
  // "generative" (not a made-up "inkless" modifier) — instrument-workbench.css's
  // mobile-collapse rules for .synth-voices/.dn-floating-controls/.synth-presets
  // are scoped to `:is(.dn-root--synth, .dn-root--generative)` (see that file,
  // e.g. line ~496). A bespoke `dn-root--inkless` class matches NEITHER selector,
  // so the rail and Dock never collapsed into drawers on mobile — they sat
  // permanently open, overlapping the stage (found live). Reusing one of the
  // two names the verbatim (byte-identical, uneditable) CSS already recognizes
  // is the only way to get that behavior without touching the copied file.
  return <div className={classes("synth-shell", "dn-root", "dn-root--generative")}>{children}</div>;
}

export function PrintBody({ children }: { readonly children: ReactNode }) {
  return <div className="synth-body">{children}</div>;
}

export function PrintRail({
  id,
  title,
  action,
  open,
  children,
}: {
  readonly id: string;
  readonly title: ReactNode;
  readonly action?: ReactNode;
  readonly open?: boolean;
  readonly children: ReactNode;
}) {
  return <aside id={id} className={classes("synth-voices", open && "is-mobile-open")}>
    <div className="synth-voices-head"><span>{title}</span>{action}</div>
    <div className="synth-voices-list">{children}</div>
  </aside>;
}

export function PrintMain({ children, elementRef }: { readonly children: ReactNode; readonly elementRef?: Ref<HTMLElement> }) {
  return <main className="synth-main" ref={elementRef}>{children}</main>;
}

export function PrintViewport({ children, className, elementRef }: { readonly children?: ReactNode; readonly className?: string; readonly elementRef?: Ref<HTMLDivElement> }) {
  return <div className={classes("synth-viewport", className)} ref={elementRef}>{children}</div>;
}

export function PrintTray({
  id,
  label,
  open,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly open?: boolean;
  readonly children: ReactNode;
}) {
  return <div id={id} className={classes("synth-presets", open && "is-mobile-open")} role="list" aria-label={label}>{children}</div>;
}

export interface PrintMobileTab {
  readonly id: string;
  readonly label: string;
  readonly controls: string;
  readonly expanded: boolean;
  readonly onClick: () => void;
}

export function PrintMobileTabs({ label, items }: { readonly label: string; readonly items: readonly PrintMobileTab[] }) {
  return <nav className="dn-mobile-tabs" aria-label={label}>
    {items.map((item) => <button
      type="button"
      className={classes("dn-mobile-tabs__button", item.expanded && "is-active")}
      aria-controls={item.controls}
      aria-expanded={item.expanded}
      onClick={item.onClick}
      key={item.id}
    >{item.label}</button>)}
  </nav>;
}
