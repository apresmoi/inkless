// The right panel: settings of the selected element, or of the label itself.
import type { Design, Element, ImageFilter, TextElement } from "inkless";
import { FilterControls, NumField, Row, Section, Seg, Slider, Toggle } from "../ui";
import { updateElement } from "../state";

const FONTS: { value: NonNullable<TextElement["font"]>; label: string }[] = [
  { value: "sans", label: "Sans" },
  { value: "serif", label: "Serif" },
  { value: "mono", label: "Mono" },
  { value: "display", label: "Display" },
];

const TYPE_NAMES: Record<Element["type"], string> = { text: "text", image: "image", shape: "shape", qr: "QR code", barcode: "barcode", path: "piece" };

export function Properties({
  design, pageIndex, element, onChange, onReplaceImage,
}: {
  design: Design;
  pageIndex: number;
  element: Element | null;
  onChange: (design: Design, key?: string) => void;
  onReplaceImage: () => void;
}) {
  if (!element) return <LabelSettings design={design} onChange={onChange} />;
  const set = (patch: Partial<Element>, key = Object.keys(patch).join()) =>
    onChange(updateElement(design, pageIndex, element.id, patch), `${element.id}:${key}`);

  return (
    <Section title={`Selected · ${TYPE_NAMES[element.type]}`} className="props">
      {element.type === "text" && (
        <>
          <textarea
            className="field"
            aria-label="Text"
            rows={Math.min(4, element.text.split("\n").length + 1)}
            value={element.text}
            onChange={(event) => set({ text: event.target.value })}
          />
          <Row label="Font">
            <select className="v" value={element.font ?? "sans"} onChange={(event) => set({ font: event.target.value as TextElement["font"] })}>
              {FONTS.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}
            </select>
          </Row>
          <Row label="Size">
            <span className="v pair">
              <button type="button" className={element.sizePt ? undefined : "on"} onClick={() => set({ sizePt: element.sizePt ? undefined : 10 })}>
                fit box
              </button>
              {element.sizePt !== undefined && (
                <input type="number" aria-label="Size in points" min={4} max={200} step={1} value={element.sizePt}
                  onChange={(event) => Number(event.target.value) > 0 && set({ sizePt: Number(event.target.value) })} />
              )}
              <em>pt</em>
            </span>
          </Row>
          <Seg label="Weight" value={element.weight ?? 400} onChange={(weight) => set({ weight })}
            options={[{ value: 400, label: "Regular" }, { value: 700, label: "Bold" }]} />
          <Seg label="Align" value={element.align ?? "left"} onChange={(align) => set({ align })}
            options={[{ value: "left", label: "Left" }, { value: "center", label: "Center" }, { value: "right", label: "Right" }]} />
        </>
      )}
      {element.type === "image" && (
        <>
          <Seg label="Fit" value={element.fit ?? "contain"} onChange={(fit) => set({ fit })}
            options={[{ value: "contain", label: "Fit" }, { value: "cover", label: "Fill" }, { value: "stretch", label: "Stretch" }]} />
          <FilterControls
            filter={element.filter ?? { mode: "dither", style: "floyd" }}
            onChange={(filter: ImageFilter, key) => set({ filter }, `filter.${key}`)}
          />
          <button type="button" className="btn small" onClick={onReplaceImage}>Replace image</button>
        </>
      )}
      {element.type === "shape" && (
        <>
          <Seg label="Shape" value={element.shape} onChange={(shape) => set({ shape, ...(shape === "line" ? { h: 0 } : element.h ? {} : { h: 10 }) })}
            options={[{ value: "rect", label: "Box" }, { value: "ellipse", label: "Ellipse" }, { value: "line", label: "Line" }]} />
          <NumField label="Stroke" unit="mm" step={0.1} min={0.1} max={10} value={element.strokeMm ?? 0.3} onChange={(strokeMm) => set({ strokeMm })} />
          {element.shape !== "line" && <Toggle label="Filled" checked={!!element.fill} onChange={(fill) => set({ fill })} />}
          {element.shape === "rect" && (
            <NumField label="Corner" unit="mm" step={0.5} min={0} max={50} value={element.radiusMm ?? 0} onChange={(radiusMm) => set({ radiusMm })} />
          )}
        </>
      )}
      {(element.type === "qr" || element.type === "barcode") && (
        <input className="field" aria-label={element.type === "qr" ? "QR link or text" : "Barcode value"} value={element.value}
          onChange={(event) => set({ value: event.target.value })} />
      )}
      {element.type === "path" && (
        <>
          <NumField label="Line" unit="mm" step={0.1} min={0.1} max={10} value={element.strokeMm ?? 0.3} onChange={(strokeMm) => set({ strokeMm })} />
          <Toggle label="Filled" checked={!!element.fill} onChange={(fill) => set({ fill })} />
        </>
      )}
      <div className="grid2">
        <NumField label="X" unit="mm" value={element.x} onChange={(x) => set({ x })} />
        <NumField label="Y" unit="mm" value={element.y} onChange={(y) => set({ y })} />
        <NumField label="W" unit="mm" min={0.5} value={element.w} onChange={(w) => set({ w })} />
        {!(element.type === "shape" && element.shape === "line") && <NumField label="H" unit="mm" min={0.5} value={element.h} onChange={(h) => set({ h })} />}
        <NumField label="Turn" unit="°" step={15} value={element.rotation ?? 0} onChange={(rotation) => set({ rotation: ((rotation % 360) + 360) % 360 })} />
      </div>
      <Toggle label="White on black" checked={!!element.invert} onChange={(invert) => set({ invert })} />
    </Section>
  );
}

function LabelSettings({ design, onChange }: { design: Design; onChange: (design: Design, key?: string) => void }) {
  return (
    <Section title="Label" className="props">
      <input className="field" aria-label="Label name" placeholder="Label name" value={design.title ?? ""}
        onChange={(event) => onChange({ ...design, title: event.target.value }, "title")} />
      <p className="hint">Click something on the label to change it. Drag to move, corners to resize, the top knob to turn.</p>
    </Section>
  );
}

/** How hard the head burns: PM290 takes 1 to 15; HP6-C and JD-166 take three steps. */
export function BurnControl({ design, onChange }: { design: Design; onChange: (design: Design, key?: string) => void }) {
  const set = (density: number) => onChange({ ...design, density }, "density");
  if (design.printer === "hp6") {
    return (
      <Section title="Print">
        <Seg label="Burn" value={design.density ?? 9} onChange={set}
          options={[{ value: 5, label: "Light" }, { value: 9, label: "Normal" }, { value: 13, label: "Dark" }]} />
      </Section>
    );
  }
  if (design.printer === "jd166") {
    return (
      <Section title="Print">
        <Seg label="Burn" value={design.density ?? 2} onChange={set}
          options={[{ value: 1, label: "Light" }, { value: 2, label: "Normal" }, { value: 4, label: "Dark" }]} />
      </Section>
    );
  }
  return (
    <Section title="Print">
      <Slider label="Burn" value={design.density ?? 10} min={1} max={15} onChange={set} unit="/ 15" />
    </Section>
  );
}
