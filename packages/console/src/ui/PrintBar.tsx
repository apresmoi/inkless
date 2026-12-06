import { useState, type ReactNode } from "react";
import type { ConnectionState } from "../connection";

/**
 * Save and print buttons with the printer's latest word underneath. For designs
 * with several labels: pick which to print ("2,4-5"), and after a failed print,
 * one click prints only the labels that did not come out.
 */
export function PrintBar({
  state, printLabel = "Print", pageCount = 1, leftover, onPrint, onSave, children,
}: {
  state: ConnectionState;
  printLabel?: string;
  pageCount?: number;
  /** labels left after a failed print, like "3-5" */
  leftover?: string;
  onPrint: (pages?: string) => void;
  onSave: () => void;
  children?: ReactNode;
}) {
  const [pages, setPages] = useState("");
  const busy = state.printer.status === "printing" || state.printer.status === "connecting";
  return (
    <div className="print-bar">
      {children}
      {pageCount > 1 && (
        <label className="row pages-pick">
          <span>Labels to print</span>
          <input className="field" aria-label="Labels to print" placeholder={`all ${pageCount}`} value={pages}
            onChange={(event) => setPages(event.target.value)} />
        </label>
      )}
      {leftover && !busy && (
        <div className="leftover" role="status">
          <span>Labels {leftover} did not print.</span>
          <button type="button" className="btn small" onClick={() => onPrint(leftover)}>Print labels {leftover}</button>
        </div>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={onSave}>Save PNG</button>
        <button type="button" className="btn primary" onClick={() => onPrint(pages.trim() || undefined)} disabled={!state.canPrint || busy}>
          {state.printer.status === "printing" ? "Printing…" : pages.trim() ? `Print labels ${pages.trim()}` : printLabel}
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
