import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DOTS_PER_MM, formatPageList, parsePageList, type Design } from "inkless";
import type { ConnectionState } from "../connection";
import { useRenderedDesign } from "../hooks";
import { Bits } from "./Bits";

/**
 * Save and print buttons with the printer's latest word underneath. A design
 * with several labels opens a picker first: every label as a preview with a
 * checkbox. After a failed print, the picker opens with the leftovers ticked.
 */
export function PrintBar({
  state, printLabel = "Print", design, leftover, onPrint, onSave, children,
}: {
  state: ConnectionState;
  printLabel?: string;
  /** the design being printed; with several labels, Print asks which */
  design?: Design;
  /** labels left after a failed print, like "3-5" */
  leftover?: string;
  onPrint: (pages?: string) => void;
  onSave: () => void;
  children?: ReactNode;
}) {
  const [picking, setPicking] = useState<number[] | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  // The picker covers the whole console, not just the side panel it opens from.
  const host = bar.current?.closest<HTMLElement>(".inkless-console") ?? null;
  const count = design?.pages.length ?? 1;
  const busy = state.printer.status === "printing" || state.printer.status === "connecting";
  const all = () => Array.from({ length: count }, (_, i) => i);
  const print = (pages: number[]) => {
    setPicking(null);
    onPrint(pages.length === count ? undefined : formatPageList(pages));
  };
  return (
    <div className="print-bar" ref={bar}>
      {children}
      {leftover && !busy && (
        <div className="leftover" role="status">
          <span>Labels {leftover} did not print.</span>
          <button type="button" className="btn small" onClick={() => setPicking(parsePageList(leftover, count))}>Print them</button>
        </div>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={onSave}>Save PNG</button>
        <button type="button" className="btn primary" onClick={() => (count > 1 ? setPicking(all()) : onPrint())} disabled={!state.canPrint || busy}>
          {state.printer.status === "printing" ? "Printing…" : printLabel}
        </button>
      </div>
      {!state.canPrint && (
        <p className="hint">This page can't reach a printer. Run npx inkless console on this computer, or save a PNG.</p>
      )}
      {state.canPrint && state.printer.message && (
        <p className={`status-line ${state.printer.status}`} role="status">{state.printer.message}</p>
      )}
      {picking && design && (() => {
        const picker = <LabelPicker design={design} picked={picking} onChange={setPicking} onCancel={() => setPicking(null)} onPrint={print} />;
        return host ? createPortal(picker, host) : picker;
      })()}
    </div>
  );
}

/** Every label as a small preview to tick or untick before printing. */
function LabelPicker({ design, picked, onChange, onCancel, onPrint }: {
  design: Design;
  picked: number[];
  onChange: (picked: number[]) => void;
  onCancel: () => void;
  onPrint: (picked: number[]) => void;
}) {
  const { result: pages } = useRenderedDesign(design);
  const toggle = (i: number) => onChange(picked.includes(i) ? picked.filter((p) => p !== i) : [...picked, i].sort((a, b) => a - b));
  return (
    <div className="picker-backdrop" onClick={onCancel}>
      <div className="picker" role="dialog" aria-modal="true" aria-label="Pick labels to print" onClick={(event) => event.stopPropagation()}>
        <header>
          <h4>Print which labels?</h4>
          <div className="actions small">
            <button type="button" className="btn small" onClick={() => onChange(design.pages.map((_, i) => i))}>All</button>
            <button type="button" className="btn small" onClick={() => onChange([])}>None</button>
          </div>
        </header>
        <div className="picker-dots" role="group" aria-label="Labels">
          {design.pages.map((page, i) => (
            <button key={page.id} type="button" className={`dot${picked.includes(i) ? " on" : ""}`} aria-pressed={picked.includes(i)}
              title={page.name ?? `Label ${i + 1}`} onClick={() => toggle(i)}>{i + 1}</button>
          ))}
        </div>
        <div className="picker-grid">
          {design.pages.map((page, i) => (
            <label key={page.id} className={`picker-item${picked.includes(i) ? " on" : ""}`}>
              <input type="checkbox" checked={picked.includes(i)} onChange={() => toggle(i)} aria-label={`Label ${i + 1}`} />
              <span className="picker-thumb">{pages?.[i] && <Bits page={pages[i]} pxPerMm={Math.min(2.4, 96 / (pages[i].height / DOTS_PER_MM))} />}</span>
              <span className="picker-name">{page.name ?? `Label ${i + 1}`}</span>
            </label>
          ))}
        </div>
        <footer className="actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn primary" disabled={!picked.length} onClick={() => onPrint(picked)}>
            {picked.length === design.pages.length ? `Print all ${picked.length}` : `Print ${picked.length} of ${design.pages.length}`}
          </button>
        </footer>
      </div>
    </div>
  );
}
