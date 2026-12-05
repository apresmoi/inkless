import type { ReactNode } from "react";
import type { ConnectionState } from "../connection";

/** Save and print buttons with the printer's latest word underneath. */
export function PrintBar({
  state, printLabel = "Print", onPrint, onSave, children,
}: {
  state: ConnectionState;
  printLabel?: string;
  onPrint: () => void;
  onSave: () => void;
  children?: ReactNode;
}) {
  const busy = state.printer.status === "printing" || state.printer.status === "connecting";
  return (
    <div className="print-bar">
      {children}
      <div className="actions">
        <button type="button" className="btn" onClick={onSave}>Save PNG</button>
        <button type="button" className="btn primary" onClick={onPrint} disabled={!state.canPrint || busy}>
          {state.printer.status === "printing" ? "Printing…" : printLabel}
        </button>
      </div>
      {!state.canPrint && (
        <p className="hint">Printing from the browser needs Chrome or Edge on a computer. You can still save a PNG.</p>
      )}
      {state.canPrint && state.printer.message && (
        <p className={`status-line ${state.printer.status}`} role="status">{state.printer.message}</p>
      )}
    </div>
  );
}
