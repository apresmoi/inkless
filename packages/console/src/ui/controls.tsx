// Small shared controls in the look of the mock.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

/** A titled group; `info` hides behind an (i) next to the title until asked for. */
export function Section({ title, info, children, className }: { title: ReactNode; info?: ReactNode; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className={className}>
      <h4>
        {title}
        {info && (
          <button type="button" className={`info${open ? " on" : ""}`} aria-expanded={open}
            aria-label={`About ${typeof title === "string" ? title.toLowerCase() : "this"}`} onClick={() => setOpen(!open)}>i</button>
        )}
      </h4>
      {info && open && <p className="hint info-text">{info}</p>}
      {children}
    </section>
  );
}

export function Seg<T extends string | number>({
  value, options, onChange, label, columns,
}: {
  value: T;
  options: { value: T; label: ReactNode; disabled?: boolean }[];
  onChange: (value: T) => void;
  label: string;
  columns?: number;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label} style={columns ? { gridTemplateColumns: `repeat(${columns}, 1fr)`, display: "grid" } : undefined}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          className={option.value === value ? "on" : undefined}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="row">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A number box that lets you type freely and applies the value when it parses. */
export function NumField({
  label, value, onChange, step = 0.5, min, max, unit,
}: {
  label: ReactNode;
  value: number | undefined;
  onChange: (value: number) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
}) {
  const shown = value === undefined ? "" : String(Math.round(value * 100) / 100);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  return (
    <Row label={label}>
      <span className="v">
        <input
          type="number"
          inputMode="decimal"
          value={text}
          step={step}
          min={min}
          max={max}
          onChange={(event) => {
            setText(event.target.value);
            const next = Number(event.target.value);
            if (event.target.value !== "" && Number.isFinite(next)) {
              onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next)));
            }
          }}
          onBlur={() => setText(shown)}
        />
        {unit && <em>{unit}</em>}
      </span>
    </Row>
  );
}

export function Slider({
  label, value, min, max, step = 1, onChange, unit,
}: {
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  /** shown after the typed number, like "mm" */
  unit?: string;
}) {
  const percent = ((value - min) / (max - min)) * 100;
  // What is being typed, kept apart so "1" on the way to "12" is not clamped.
  const [typed, setTyped] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const commit = () => {
    if (typed !== null && typed.trim() !== "" && Number.isFinite(Number(typed))) onChange(clamp(Number(typed)));
    setTyped(null);
  };
  return (
    <div className="slider-field">
      <div className="row">
        <span>{label}</span>
        <span className="v">
          <input type="number" className="slider-number" aria-label={typeof label === "string" ? `${label} number` : undefined}
            min={min} max={max} step={step} value={typed ?? String(value)}
            onChange={(event) => {
              const text = event.target.value;
              setTyped(text);
              const n = Number(text);
              if (text.trim() !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(n);
            }}
            onBlur={commit}
            onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
          {unit && <span className="unit">{unit}</span>}
        </span>
      </div>
      <input
        type="range"
        className="slider"
        aria-label={typeof label === "string" ? label : undefined}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ "--p": `${percent}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </div>
  );
}

export function Toggle({ label, checked, onChange }: { label: ReactNode; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="row toggle">
      <span>{label}</span>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function Logo() {
  return (
    <div className="logo">
      <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="3" y="4" width="26" height="8" rx="2" fill="#f4f4f5" />
        <rect x="6" y="8" width="20" height="2.5" rx="1" fill="#111214" />
        <path d="M8.5 10.5h15v17l-2.5-2-2.5 2-2.5-2-2.5 2-2.5-2-2.5 2v-17z" fill="#ffffff" />
        <rect x="11" y="13" width="2" height="2" fill="#111214" />
        <rect x="15" y="13" width="2" height="2" fill="#111214" />
        <rect x="19" y="13" width="2" height="2" fill="#111214" />
        <rect x="13" y="15" width="2" height="2" style={{ fill: "var(--accent)" }} />
        <rect x="17" y="15" width="2" height="2" style={{ fill: "var(--accent)" }} />
        <rect x="11" y="18" width="10" height="2" fill="#111214" />
      </svg>
      <span className="wm">inkless<em /></span>
    </div>
  );
}

const ICONS: Record<string, ReactNode> = {
  text: <path d="M4 5h12M10 5v11" />,
  image: <><rect x="3" y="4" width="14" height="12" rx="2" /><path d="M3 13l4-4 4 4 2-2 4 4" /></>,
  shape: <circle cx="10" cy="10" r="6" />,
  qr: <><rect x="3" y="3" width="5" height="5" /><rect x="12" y="3" width="5" height="5" /><rect x="3" y="12" width="5" height="5" /><path d="M12 12h2v2h-2zM15 15h2v2h-2z" /></>,
  barcode: <path d="M4 4v12M7 4v12M9 4v12M12 4v12M15 4v12M16 4v12" />,
  line: <path d="M3 10h14" />,
  draw: <path d="M4 15c2-6 4 2 6-3s3-6 6-4" />,
  up: <path d="M6 12l4-4 4 4" />,
  down: <path d="M6 8l4 4 4-4" />,
  trash: <path d="M5 6h10M8 6V4h4v2M6.5 6l.7 10h5.6l.7-10" />,
  undo: <path d="M7 5L3 9l4 4M3 9h9a5 5 0 010 10h-2" />,
  redo: <path d="M13 5l4 4-4 4M17 9H8a5 5 0 000 10h2" />,
};

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return <svg viewBox="0 0 20 20" aria-hidden="true">{ICONS[name]}</svg>;
}
