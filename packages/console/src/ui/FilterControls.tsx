import type { ImageFilter } from "inkless";
import { Seg, Slider, Toggle } from "./controls";

const MODES: { value: ImageFilter["mode"]; label: string }[] = [
  { value: "dither", label: "Dither" },
  { value: "threshold", label: "Threshold" },
  { value: "edges", label: "Edges" },
  { value: "outline", label: "Outline" },
  { value: "halftone", label: "Halftone" },
];

const STYLES: { value: NonNullable<ImageFilter["style"]>; label: string }[] = [
  { value: "floyd", label: "Floyd" },
  { value: "atkinson", label: "Atkinson" },
  { value: "ordered", label: "Ordered" },
];

/** How a picture turns into black dots: shared by the image studio and image elements. */
export function FilterControls({ filter, onChange }: { filter: ImageFilter; onChange: (filter: ImageFilter, key: string) => void }) {
  const set = (patch: Partial<ImageFilter>) => onChange({ ...filter, ...patch }, Object.keys(patch).join());
  const signed = (v: number) => (v > 0 ? `+${v}` : String(v));
  return (
    <div className="filter-controls">
      <Seg label="Look" value={filter.mode} options={MODES} onChange={(mode) => set({ mode })} columns={3} />
      {filter.mode === "dither" && <Seg label="Dither style" value={filter.style ?? "floyd"} options={STYLES} onChange={(style) => set({ style })} />}
      {filter.mode !== "dither" && filter.mode !== "halftone" && (
        <Slider label="Level" value={filter.level ?? 128} min={0} max={255} onChange={(level) => set({ level })} />
      )}
      <Slider label="Brightness" value={filter.brightness ?? 0} min={-255} max={255} onChange={(brightness) => set({ brightness })} format={signed} />
      <Slider label="Contrast" value={filter.contrast ?? 0} min={-255} max={255} onChange={(contrast) => set({ contrast })} format={signed} />
      <Slider label="Gamma" value={filter.gamma ?? 1} min={0.2} max={3} step={0.05} onChange={(gamma) => set({ gamma })} format={(v) => v.toFixed(2)} />
      {(filter.mode === "edges" || filter.mode === "outline") && (
        <Slider label="Line" value={filter.lineMm ?? 0.25} min={0.125} max={1} step={0.125} onChange={(lineMm) => set({ lineMm })} format={(v) => `${v} mm`} />
      )}
      {filter.mode === "halftone" && (
        <Slider label="Dot size" value={filter.cellMm ?? 1} min={0.5} max={3} step={0.125} onChange={(cellMm) => set({ cellMm })} format={(v) => `${v} mm`} />
      )}
      <Toggle label="Invert" checked={!!filter.invert} onChange={(invert) => set({ invert })} />
    </div>
  );
}
