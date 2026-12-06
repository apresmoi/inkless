import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DOTS_PER_MM, formatPageList, parsePageList, type Design } from "inkless";
import type { ConnectionState } from "../connection";
import { useRenderedDesign } from "../hooks";
import { Bits } from "./Bits";

/**
 * Save and print buttons with the printer's latest word underneath. A design
 * with several labels shows them as numbered dots above the button, all ticked:
 * untick the ones to skip. After a failed print, the dots tick just the leftovers.
 */
export function PrintBar({
  state, printLabel = "Print", design, leftover, onPrint, onSave, children,
}: {
  state: ConnectionState;
  printLabel?: string;
  /** the design being printed; with several labels, the dots pick which */
  design?: Design;
  /** labels left after a failed print, like "3-5" */
  leftover?: string;
  onPrint: (pages?: string) => void;
  onSave: () => void;
  children?: ReactNode;
}) {
  const count = design?.pages.length ?? 1;
  const all = () => Array.from({ length: count }, (_, i) => i);
  const [picked, setPicked] = useState(all);
  const [previewing, setPreviewing] = useState(false);
  useEffect(() => setPicked(all()), [count]); // eslint-disable-line react-hooks/exhaustive-deps
  const bar = useRef<HTMLDivElement>(null);
  // The previews cover the whole console, not just the side panel they open from.
  const host = bar.current?.closest<HTMLElement>(".inkless-console") ?? null;
  const busy = state.printer.status === "printing" || state.printer.status === "connecting";
  const several = count > 1 && design;
  const print = () => onPrint(!several || picked.length === count ? undefined : formatPageList(picked));
  const label = !several ? printLabel : picked.length === count ? `Print all ${count}` : `Print ${picked.length} of ${count}`;
  return (
    <div className="print-bar" ref={bar}>
      {children}
      {several && (
        <div className="pick">
          <div className="pick-head">
            <span>Labels to print</span>
            <div className="actions small">
              <button type="button" className="btn small" onClick={() => setPicked(all())}>All</button>
              <button type="button" className="btn small" onClick={() => setPicked([])}>None</button>
              <button type="button" className="btn small" onClick={() => setPreviewing(true)}>See them</button>
            </div>
          </div>
          <Dots count={count} names={design.pages.map((page, i) => page.name ?? `Label ${i + 1}`)} picked={picked} onChange={setPicked} />
        </div>
      )}
      {leftover && !busy && (
        <div className="leftover" role="status">
          <span>Labels {leftover} did not print.</span>
          <button type="button" className="btn small" onClick={() => setPicked(parsePageList(leftover, count))}>Pick them</button>
        </div>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={onSave}>Save PNG</button>
        <button type="button" className="btn primary" onClick={print} disabled={!state.canPrint || busy || !picked.length}>
          {state.printer.status === "printing" ? "Printing…" : label}
        </button>
      </div>
      {!state.canPrint && (
        <p className="hint">This page can't reach a printer. Run npx inkless console on this computer, or save a PNG.</p>
      )}
      {state.canPrint && state.printer.message && (
        <p className={`status-line ${state.printer.status}`} role="status">{state.printer.message}</p>
      )}
      {previewing && several && (() => {
        const previews = <LabelPreviews design={design} picked={picked} onChange={setPicked} onClose={() => setPreviewing(false)} />;
        return host ? createPortal(previews, host) : previews;
      })()}
    </div>
  );
}

/** One numbered dot per label; a filled dot prints. */
function Dots({ count, names, picked, onChange }: { count: number; names: string[]; picked: number[]; onChange: (picked: number[]) => void }) {
  return (
    <div className="picker-dots" role="group" aria-label="Labels to print">
      {Array.from({ length: count }, (_, i) => (
        <button key={i} type="button" className={`dot${picked.includes(i) ? " on" : ""}`} aria-pressed={picked.includes(i)}
          aria-label={names[i]} title={names[i]} onClick={() => onChange(toggle(picked, i))}>{i + 1}</button>
      ))}
    </div>
  );
}

const toggle = (picked: number[], i: number) => (picked.includes(i) ? picked.filter((p) => p !== i) : [...picked, i].sort((a, b) => a - b));

/** Every label as a small preview, ticked like its dot. */
function LabelPreviews({ design, picked, onChange, onClose }: {
  design: Design;
  picked: number[];
  onChange: (picked: number[]) => void;
  onClose: () => void;
}) {
  const { result: pages } = useRenderedDesign(design);
  return (
    <div className="picker-backdrop" onClick={onClose}>
      <div className="picker" role="dialog" aria-modal="true" aria-label="Labels to print" onClick={(event) => event.stopPropagation()}>
        <header>
          <h4>Labels to print</h4>
          <div className="actions small">
            <button type="button" className="btn small" onClick={() => onChange(design.pages.map((_, i) => i))}>All</button>
            <button type="button" className="btn small" onClick={() => onChange([])}>None</button>
          </div>
        </header>
        <div className="picker-grid">
          {design.pages.map((page, i) => (
            <label key={page.id} className={`picker-item${picked.includes(i) ? " on" : ""}`}>
              <input type="checkbox" checked={picked.includes(i)} onChange={() => onChange(toggle(picked, i))} aria-label={`Label ${i + 1}`} />
              <span className="picker-thumb">{pages?.[i] && <Bits page={pages[i]} pxPerMm={Math.min(2.4, 96 / (pages[i].height / DOTS_PER_MM))} />}</span>
              <span className="picker-name">{page.name ?? `Label ${i + 1}`}</span>
            </label>
          ))}
        </div>
        <footer className="actions">
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>
  );
}
