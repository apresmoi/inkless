// Image mode's rail (Step 3 rework): no file input here at all — choosing an
// image happens from the big drop/click target in the middle of the STAGE
// (PaperStage.tsx's empty state) or by dropping anywhere on it. This panel
// instead holds every image-specific adjustment: brightness/contrast/gamma/
// tint (channel weighting) applied to the grayscale BEFORE dithering, a
// pre-dither invert (photographic negative), geometry (rotate 90°/scale),
// and the dither method + threshold that used to live in the Dock — grouped
// here since they're all "how this image becomes the 1-bit result" controls
// a photo, uniquely among the three modes, actually needs tuned together.
export type DitherMethod = "threshold" | "floyd-steinberg";

export interface ImageAdjustments {
  readonly brightness: number; // -100..100, default 0
  readonly contrast: number; // -100..100, default 0
  readonly gamma: number; // 0.2..3, default 1
  readonly tintR: number; // 0..2, default 1 (multiplier on BT.601's own R weight)
  readonly tintG: number;
  readonly tintB: number;
  readonly invert: boolean; // pre-dither photographic negative
  readonly rotate: 0 | 90 | 180 | 270;
  readonly scalePercent: number; // 25..200, default 100 = plain fit-to-width
}

export const DEFAULT_IMAGE_ADJUSTMENTS: ImageAdjustments = {
  brightness: 0,
  contrast: 0,
  gamma: 1,
  tintR: 1,
  tintG: 1,
  tintB: 1,
  invert: false,
  rotate: 0,
  scalePercent: 100,
};

function Slider({ label, value, min, max, step = 1, format, onChange }: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly format?: (v: number) => string;
  readonly onChange: (v: number) => void;
}) {
  return (
    <label className="pm-field pm-field--slider">
      <span className="pm-field-row">
        <span>{label}</span>
        <b>{format ? format(value) : value}</b>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export function ImageRail({ adjustments, onAdjustments, ditherMethod, onDither, threshold, onThreshold }: {
  readonly adjustments: ImageAdjustments;
  readonly onAdjustments: (partial: Partial<ImageAdjustments>) => void;
  readonly ditherMethod: DitherMethod;
  readonly onDither: (m: DitherMethod) => void;
  readonly threshold: number;
  readonly onThreshold: (v: number) => void;
}) {
  const a = adjustments;
  return (
    <div className="pm-field-group">
      <p className="pm-rail-section-label">Adjustments</p>
      <Slider label="Brightness" value={a.brightness} min={-100} max={100} onChange={(v) => onAdjustments({ brightness: v })} />
      <Slider label="Contrast" value={a.contrast} min={-100} max={100} onChange={(v) => onAdjustments({ contrast: v })} />
      <Slider label="Gamma" value={a.gamma} min={0.2} max={3} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => onAdjustments({ gamma: v })} />

      <p className="pm-rail-section-label">Tint (channel weighting)</p>
      <Slider label="Red" value={a.tintR} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => onAdjustments({ tintR: v })} />
      <Slider label="Green" value={a.tintG} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => onAdjustments({ tintG: v })} />
      <Slider label="Blue" value={a.tintB} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={(v) => onAdjustments({ tintB: v })} />

      <label className="pm-checkbox-field">
        <input type="checkbox" checked={a.invert} onChange={(e) => onAdjustments({ invert: e.target.checked })} />
        <span>Invert (negative)</span>
      </label>

      <p className="pm-rail-section-label">Geometry</p>
      <div className="pm-field">
        <span>Rotate</span>
        <button
          type="button"
          className="pm-rotate-btn"
          onClick={() => onAdjustments({ rotate: ((a.rotate + 90) % 360) as ImageAdjustments["rotate"] })}
          title="Rotate the source image 90° clockwise"
        >
          {a.rotate}° — rotate 90°
        </button>
      </div>
      <Slider label="Scale" value={a.scalePercent} min={25} max={200} step={5} format={(v) => `${v}%`} onChange={(v) => onAdjustments({ scalePercent: v })} />

      <p className="pm-rail-section-label">Dither</p>
      <div className="pm-radio-row">
        <label>
          <input type="radio" name="dither" checked={ditherMethod === "threshold"} onChange={() => onDither("threshold")} />
          threshold
        </label>
        <label>
          <input type="radio" name="dither" checked={ditherMethod === "floyd-steinberg"} onChange={() => onDither("floyd-steinberg")} />
          floyd&ndash;steinberg
        </label>
      </div>
      <Slider label="Threshold" value={threshold} min={0} max={255} onChange={onThreshold} />
    </div>
  );
}
