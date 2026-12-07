import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DOTS_PER_MM, formatPageList, parsePageList, type Design } from "inkless";
import type { ConnectionState } from "../shared/connection";
import { useRenderedDesign } from "../shared/hooks";
import { Bits } from "./Bits";

/**
 * Save and print buttons with the printer's latest word underneath. A design
 * with several labels gets a slim "Labels to print" field: it opens a popover
 * of every label in tiny, all picked; click one to cross it out. After a failed
 * print, the field picks just the leftovers.
 */
export function PrintBar({
  state, printLabel = "Print", design, leftover, onPrint, onSave, children,
}: {
  state: ConnectionState;
  printLabel?: string;
  /** the design being printed; with several labels, the field picks which */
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
  const [open, setOpen] = useState(false);
  useEffect(() => setPicked(all()), [count]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = state.printer.status === "printing" || state.printer.status === "connecting";
  const several = count > 1 && design;
  const print = () => onPrint(!several || picked.length === count ? undefined : formatPageList(picked));
  const label = !several ? printLabel : picked.length === count ? `Print all ${count}` : `Print ${picked.length} of ${count}`;
  return (
    <div className="print-bar">
      {children}
      {several && <PickField design={design} picked={picked} onChange={setPicked} open={open} setOpen={setOpen} />}
      {leftover && !busy && (
        <div className="leftover" role="status">
          <span>Labels {leftover} did not print.</span>
          <button type="button" className="btn small" onClick={() => { setPicked(parsePageList(leftover, count)); setOpen(true); }}>Pick them</button>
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
    </div>
  );
}

const TILE_PX = 52;

/** The slim field and, when open, a popover of every label in tiny; crossed-out labels are skipped. */
function PickField({ design, picked, onChange, open, setOpen }: {
  design: Design;
  picked: number[];
  onChange: (picked: number[]) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const count = design.pages.length;
  const field = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const { result: pages } = useRenderedDesign(open ? design : null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!pop.current?.contains(target) && !field.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", escape); };
  }, [open, setOpen]);
  // The popover floats above the field over the whole console, so the side panel never clips it.
  const host = field.current?.closest<HTMLElement>(".inkless-console") ?? null;
  const box = open ? field.current?.getBoundingClientRect() : undefined;
  const summary = picked.length === count ? `All ${count}` : picked.length ? formatPageList(picked).replace(/,/g, ", ") : "None";
  const popover = open && (
    <div ref={pop} className="pick-pop" role="dialog" aria-label="Labels to print"
      style={box ? { left: box.left, bottom: window.innerHeight - box.top + 6, width: Math.max(box.width, 260) } : undefined}>
      <div className="pick-pop-head">
        <span>Click a label to skip it</span>
        <span className="actions small">
          <button type="button" className="btn small" onClick={() => onChange(design.pages.map((_, i) => i))}>All</button>
          <button type="button" className="btn small" onClick={() => onChange([])}>None</button>
        </span>
      </div>
      <div className="pick-tiles">
        {design.pages.map((page, i) => {
          const on = picked.includes(i);
          const dots = pages?.[i];
          const fit = dots ? Math.min(TILE_PX / (dots.width / DOTS_PER_MM), TILE_PX / (dots.height / DOTS_PER_MM)) : 0;
          return (
            <button key={page.id} type="button" className={`pick-tile${on ? "" : " off"}`} aria-pressed={on} aria-label={page.name ?? `Label ${i + 1}`}
              onClick={() => onChange(on ? picked.filter((p) => p !== i) : [...picked, i].sort((a, b) => a - b))}>
              <span className="pick-thumb">{dots && <Bits page={dots} pxPerMm={fit} />}</span>
              <span className="pick-num">{i + 1}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
  return (
    <>
      <button ref={field} type="button" className={`pick-field${open ? " open" : ""}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        <span>Labels to print</span>
        <b>{summary}</b>
      </button>
      {popover && (host ? createPortal(popover, host) : popover)}
    </>
  );
}
