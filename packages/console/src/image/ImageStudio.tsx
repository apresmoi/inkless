// Image studio: a picture in, a printable black and white label out, at the
// printer's real size. Same pipeline as `inkless print photo.jpg`.
import { useMemo, useRef, useState, type DragEvent } from "react";
import { designFromArtwork, type Design, type Element, type ImageFilter, type PrinterId } from "inkless";
import { imageAspect, readFileAsDataUrl, useElementSize, useRenderedPage, type ConnectionState } from "../shared";
import { Bits, FilterControls, PrintBar, Section, Seg, gridSize } from "../ui";
import { PRINTER_NAMES } from "../state";

type Source = { src: string; name: string; aspect: number };

export function ImageStudio({
  printer, state, onUse, onPrint, onSave,
}: {
  printer: PrinterId;
  state: ConnectionState;
  onUse: (el: Element) => void;
  onPrint: (design: Design) => void;
  onSave: (design: Design) => void;
}) {
  const [source, setSource] = useState<Source | null>(null);
  const [filter, setFilter] = useState<ImageFilter>({ mode: "dither", style: "atkinson" });
  const [length, setLength] = useState(0); // 0: follow the picture
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const matRef = useRef<HTMLDivElement>(null);
  const mat = useElementSize(matRef);

  const design = useMemo(
    () => source && { ...designFromArtwork({ kind: "image", src: source.src }, { printer, filter, aspect: source.aspect, heightMm: length || undefined }), title: source.name },
    [source, printer, filter, length],
  );
  const { result: rendered } = useRenderedPage(design);
  const size = design && { w: design.size.widthMm, h: design.size.heightMm };
  const scale = size ? Math.max(1, Math.min((mat.width - 120) / size.w, (mat.height - 120) / size.h, 24)) : 1;

  async function load(src: string, name: string) {
    try {
      setSource({ src, name, aspect: await imageAspect(src) });
      setError(null);
    } catch {
      setError("That file is not a picture this browser can open.");
    }
  }

  async function onFile(file: File | undefined) {
    if (file) load(await readFileAsDataUrl(file), file.name.replace(/\.[^.]+$/, ""));
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    onFile(event.dataTransfer.files[0]);
  }

  return (
    <div className="main label-main image-main" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <aside className="side">
        <Section title="Picture">
          <button type="button" className="drop" onClick={() => fileInput.current?.click()}>
            {source ? <img src={source.src} alt="" /> : <span>Drop a picture here or click to choose one</span>}
          </button>
          {source && <p className="file-name">{source.name}</p>}
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
          <button type="button" className="btn small" onClick={() => { const src = samplePicture(); if (src) load(src, "sample"); }}>Try a sample</button>
          {error && <p className="warn">{error}</p>}
        </Section>
        <Section title={printer === "jd166" ? "Page size" : "Label size"}>
          {printer === "hp6" ? (
            <Seg label="Label size" value={0} onChange={() => {}} options={[{ value: 0, label: "36×12 (fixed)" }]} />
          ) : printer === "jd166" ? (
            <Seg label="Page size" value={length} onChange={setLength}
              options={[{ value: 0, label: "Follow picture" }, { value: 297, label: "A4" }, { value: 279, label: "Letter" }, { value: 148, label: "A5" }]} />
          ) : (
            <Seg label="Label size" value={length} onChange={setLength}
              options={[{ value: 0, label: "Follow picture" }, { value: 30, label: "48×30" }, { value: 48, label: "48×48" }]} />
          )}
        </Section>
      </aside>

      <div className="mat-wrap">
        <div className="mat grid centered" ref={matRef} style={{ backgroundSize: gridSize(scale) }}>
          {design && rendered && size ? (
            <div className="paper label" style={{ width: size.w * scale, height: size.h * scale }}>
              <Bits page={rendered} pxPerMm={scale} />
              <span className="dim above">{size.w} mm · {PRINTER_NAMES[printer]}</span>
              <span className="dim beside">{size.h} mm</span>
            </div>
          ) : (
            <button type="button" className="empty-card" onClick={() => fileInput.current?.click()}>
              <strong>Drop a picture</strong>
              <span>It shows here as the printer will burn it, at real size.</span>
            </button>
          )}
        </div>
        <div className="mat-hud"><span>1 mm grid · black and white preview</span></div>
      </div>

      <aside className="side right">
        <div className="side-scroll">
          <Section title="Look">
            <FilterControls filter={filter} onChange={setFilter} />
          </Section>
        </div>
        {design && (
          <PrintBar state={state} onPrint={() => onPrint(design)} onSave={() => onSave(design)}>
            <button type="button" className="btn wide" onClick={() => onUse(design.pages[0].elements[0])}>Use in label</button>
          </PrintBar>
        )}
      </aside>
    </div>
  );
}

/** A soft lit ball on a gradient: something with tones to try the looks on. */
function samplePicture() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 400 });
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const sky = ctx.createLinearGradient(0, 0, 0, 400);
  sky.addColorStop(0, "#f4f1ea");
  sky.addColorStop(1, "#8d8a84");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 600, 400);
  ctx.fillStyle = "rgba(0,0,0,.35)";
  ctx.beginPath();
  ctx.ellipse(300, 330, 150, 30, 0, 0, Math.PI * 2);
  ctx.fill();
  const ball = ctx.createRadialGradient(250, 140, 10, 300, 200, 150);
  ball.addColorStop(0, "#ffffff");
  ball.addColorStop(0.6, "#7a7a7a");
  ball.addColorStop(1, "#151515");
  ctx.fillStyle = ball;
  ctx.beginPath();
  ctx.arc(300, 200, 130, 0, Math.PI * 2);
  ctx.fill();
  return canvas.toDataURL("image/png");
}
