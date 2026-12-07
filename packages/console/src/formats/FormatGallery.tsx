// The format gallery: ready-made labels to start from, drawn with the real
// renderer, filtered by printer and shape. The website's Formats page uses it too.
import { useMemo, useState, type ReactNode } from "react";
import { FORM_FACTORS, fillFormat, type FormFactor, type Format, type PrinterId } from "inkless";
import { useRenderedPage } from "../shared/hooks";
import { PRINTER_NAMES } from "../state/design";
import { Bits } from "../ui/Bits";

const SHAPES: Record<FormFactor, string> = { square: "Square", wide: "Wide", tall: "Tall", round: "Round", tape: "Tape", sheet: "Sheet" };
const THUMB = { w: 196, h: 150 };

/** Which printer a card shows: the filter's, or the one the format was drawn for. */
const shownOn = (format: Format, printer: PrinterId | "all") => (printer !== "all" && format.printers.includes(printer) ? printer : format.printers[0]);

export function FormatGallery({
  formats, printer: initialPrinter = "all", onPick, pickLabel = "Use", header,
}: {
  formats: Format[];
  printer?: PrinterId | "all";
  onPick: (format: Format, printer: PrinterId) => void;
  pickLabel?: string;
  header?: ReactNode;
}) {
  const [printer, setPrinter] = useState<PrinterId | "all">(initialPrinter);
  const [shape, setShape] = useState<FormFactor | "all">("all");
  const shown = formats.filter((f) => (printer === "all" || f.printers.includes(printer)) && (shape === "all" || f.formFactor === shape));
  const shapes = FORM_FACTORS.filter((s) => formats.some((f) => f.formFactor === s));
  const saved = shown.filter((f) => f.saved);
  const builtIn = shown.filter((f) => !f.saved);
  const grid = (list: Format[]) => (
    <div className="format-grid">
      {list.map((f) => <FormatCard key={`${f.saved ? "saved" : "built"}-${f.id}`} format={f} printer={shownOn(f, printer)} onPick={onPick} pickLabel={pickLabel} />)}
    </div>
  );
  return (
    <div className="inkless-gallery">
      <div className="gallery-bar">
        {header}
        <div className="chips" role="radiogroup" aria-label="Printer">
          {(["all", "pm290", "hp6"] as const).map((p) => (
            <button key={p} type="button" role="radio" aria-checked={printer === p} className={printer === p ? "on" : undefined} onClick={() => setPrinter(p)}>
              {p === "all" ? "All printers" : PRINTER_NAMES[p]}
            </button>
          ))}
        </div>
        <div className="chips" role="radiogroup" aria-label="Shape">
          {(["all", ...shapes] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={shape === s} className={shape === s ? "on" : undefined} onClick={() => setShape(s)}>
              {s === "all" ? "Any shape" : SHAPES[s]}
            </button>
          ))}
        </div>
      </div>
      {saved.length > 0 && <><h3>Your formats</h3>{grid(saved)}</>}
      {saved.length > 0 && builtIn.length > 0 && <h3>Built in</h3>}
      {grid(builtIn)}
      {shown.length === 0 && <p className="gallery-empty">No format matches. Try another printer or shape.</p>}
    </div>
  );
}

function FormatCard({ format, printer, onPick, pickLabel }: { format: Format; printer: PrinterId; onPick: (format: Format, printer: PrinterId) => void; pickLabel: string }) {
  const design = useMemo(() => fillFormat(format, {}, { printer }), [format, printer]);
  const { result } = useRenderedPage(design);
  const { widthMm: w, heightMm: h } = design.size;
  const pxPerMm = Math.min(THUMB.w / w, THUMB.h / h, 4);
  return (
    <button type="button" className="format-card" onClick={() => onPick(format, printer)} aria-label={`${pickLabel} ${format.name}`}>
      <span className="format-thumb">
        {result
          ? <Bits page={result} pxPerMm={pxPerMm} className="paper" />
          : <span className="paper" style={{ width: w * pxPerMm, height: h * pxPerMm }} />}
      </span>
      <span className="format-meta">
        <b>{format.name}{format.saved && <em>Yours</em>}</b>
        <small>{w} × {h} mm · {format.printers.map((p) => PRINTER_NAMES[p]).join(", ")}</small>
        {format.description && <span>{format.description}</span>}
      </span>
      <span className="format-use">{pickLabel}</span>
    </button>
  );
}
