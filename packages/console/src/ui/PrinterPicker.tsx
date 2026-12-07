// Visual printer picker: shows each supported printer with its picture, paper
// specs, live Bluetooth pairing/check status, Amazon printer + paper refill
// links, and a one-click path to adapt a new printer to inkless.
import { useEffect, useRef, useState } from "react";
import {
  ADAPT_PRINTER_ISSUE_URL,
  ADAPT_PRINTER_PROMPT,
  AMAZON_DISCLOSURE,
  PRINTER_CATALOG,
  amazonLink,
  getPrinterCatalog,
  type PrinterId,
} from "inkless";
import { errorText, type ConnectionState, type PairedPrinters } from "../shared";
import pm290Img from "../assets/printers/pm290.jpg";
import hp6Img from "../assets/printers/hp6.jpg";
import jd166Img from "../assets/printers/jd166.jpg";

function assetUrl(asset: string | { src: string }): string {
  return typeof asset === "string" ? asset : asset.src;
}

export const PRINTER_IMAGES: Record<PrinterId, string> = {
  pm290: assetUrl(pm290Img as string | { src: string }),
  hp6: assetUrl(hp6Img as string | { src: string }),
  jd166: assetUrl(jd166Img as string | { src: string }),
};

export function PrinterPicker({
  value,
  heightMm,
  state,
  onSelect,
  onCheck,
  onScan,
  onCopyAdapt,
}: {
  value: PrinterId;
  heightMm: number;
  state: ConnectionState;
  onSelect: (id: PrinterId) => void;
  onCheck: (id: PrinterId) => void;
  onScan?: () => Promise<PairedPrinters>;
  onCopyAdapt?: (prompt: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [paired, setPaired] = useState<PairedPrinters | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const current = getPrinterCatalog(value);
  const length = value === "pm290"
    ? ` · ${heightMm} mm long`
    : value === "jd166"
      ? ` · ${heightMm === 297 ? "A4" : heightMm === 279 ? "Letter" : `${heightMm} mm`}`
      : "";
  const status = state.printer.status;
  const activeMatches = state.printer.id === value;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function runScan() {
    if (!onScan || scanning) return;
    setScanning(true);
    setScanError(null);
    try {
      const res = await onScan();
      setPaired(res);
    } catch (error) {
      setScanError(errorText(error));
    } finally {
      setScanning(false);
    }
  }

  function toggleOpen() {
    const next = !open;
    setOpen(next);
    if (next && onScan && !paired) void runScan();
  }

  return (
    <div className="printer-picker" ref={rootRef}>
      <button
        type="button"
        className={`printer-trigger${open ? " open" : ""}`}
        aria-label="Printer"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-printer={value}
        onClick={toggleOpen}
      >
        <img className="printer-thumb" src={PRINTER_IMAGES[value]} alt="" aria-hidden="true" />
        <span className="printer-trigger-text">
          <strong>{current.name}</strong>
          <small>{current.shortMedia}{length}</small>
        </span>
        <span className="printer-caret" aria-hidden="true">▾</span>
      </button>

      {open && (
        <div className="printer-pop" role="dialog" aria-label="Choose printer">
          <div className="printer-pop-head">
            <div>
              <h4>Printers</h4>
              <p className="hint">Pick your printer, check Bluetooth, or grab paper refills.</p>
            </div>
            {onScan && (
              <button type="button" className="btn small" onClick={runScan} disabled={scanning}>
                {scanning ? "Scanning…" : "Scan paired"}
              </button>
            )}
          </div>

          <div className="printer-cards">
            {PRINTER_CATALOG.map((p) => {
              const selected = p.id === value;
              const matched = paired?.supported.filter((d) => d.id === p.id) ?? [];
              const liveState = state.printer.id === p.id ? status : null;
              return (
                <div key={p.id} className={`printer-card${selected ? " sel" : ""}`}>
                  <button
                    type="button"
                    className="printer-card-main"
                    aria-pressed={selected}
                    onClick={() => { onSelect(p.id); setOpen(false); }}
                  >
                    <img className="printer-photo" src={PRINTER_IMAGES[p.id]} alt={p.name} />
                    <div className="printer-info">
                      <div className="printer-title">
                        <strong>{p.name}</strong>
                        {selected && <span className="printer-badge on">Selected</span>}
                        {liveState === "connected" && <span className="printer-badge ok">Ready</span>}
                        {liveState === "connecting" && <span className="printer-badge">Checking…</span>}
                        {matched.length > 0 && liveState !== "connected" && (
                          <span className="printer-badge ok" title={matched.map((m) => `${m.name} (${m.address})`).join(", ")}>
                            Paired
                          </span>
                        )}
                      </div>
                      <span className="printer-also">{p.also}</span>
                      <span className="printer-media">{p.paper} · {p.printArea}</span>
                    </div>
                  </button>
                  <div className="printer-card-links">
                    {state.canPrint && (
                      <button
                        type="button"
                        className="btn small"
                        disabled={activeMatches && (status === "connecting" || status === "printing")}
                        onClick={() => {
                          if (!selected) onSelect(p.id);
                          onCheck(p.id);
                        }}
                      >
                        Check printer
                      </button>
                    )}
                    <a
                      className="btn small"
                      href={amazonLink(p.amazon.printer)}
                      target="_blank"
                      rel="sponsored noopener nofollow"
                    >
                      Buy printer
                    </a>
                    {p.amazon.refills.map((refill) => (
                      <a
                        key={refill.label}
                        className="btn small"
                        href={amazonLink(refill)}
                        target="_blank"
                        rel="sponsored noopener nofollow"
                      >
                        {refill.label}
                      </a>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {scanError && <p className="printer-scan-note warn">{scanError}</p>}
          {paired && !paired.viaBridge && paired.message && (
            <p className="printer-scan-note">{paired.message}</p>
          )}
          {paired?.viaBridge && (
            <p className="printer-scan-note">
              {paired.supported.length > 0
                ? `Paired: ${paired.supported.map((d) => d.name).join(", ")}.`
                : "No supported Bluetooth printer found paired on this computer."}
              {paired.other.length > 0 && ` Other paired devices: ${paired.other.slice(0, 3).map((d) => d.name).join(", ")}${paired.other.length > 3 ? "…" : ""}.`}
            </p>
          )}

          <div className="printer-adapt">
            <div>
              <strong>Have a different Bluetooth printer?</strong>
              <p className="hint">Connect it and let your agent probe it, capture a print, and open a PR or issue.</p>
            </div>
            <div className="printer-adapt-actions">
              {onCopyAdapt && (
                <button type="button" className="btn small" onClick={() => onCopyAdapt(ADAPT_PRINTER_PROMPT)}>
                  Copy agent guide
                </button>
              )}
              <a className="btn small" href={ADAPT_PRINTER_ISSUE_URL} target="_blank" rel="noreferrer">
                Request support
              </a>
            </div>
          </div>

          <p className="printer-disclosure">{AMAZON_DISCLOSURE}</p>
        </div>
      )}
    </div>
  );
}
