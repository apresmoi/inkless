// Blueprint: a 3D model cut into flat pieces, printed on labels, traced with a 3D pen.
import { Fragment, useEffect, useRef, useState } from "react";
import { LABELS as BLUEPRINT_LABELS, DEMO_MODELS, MODEL_TYPES, demoModel, loadModel, makeBlueprint } from "inkless/blueprint";
import {
  DOTS_PER_MM,
  type Blueprint, type BlueprintMethod, type BlueprintSettings, type Design, type LabelId, type Mesh, type Page, type PrinterId,
} from "inkless";
import type { ConnectionState } from "../connection";
import { errorText } from "../connections/store";
import { useElementSize, useRenderedDesign } from "../hooks";
import { Bits, gridSize } from "../ui/Bits";
import { Section, Seg, Slider } from "../ui/controls";
import { DEFAULTS, readBlueprintFromUrl, writeBlueprintToUrl } from "./urlState";
import { PrintBar } from "../ui/PrintBar";
import { ModelView } from "./ModelView";

const TILTS = [-1.5, 1, 2, -2, -1, 1.5];

type Model = { name: string; mesh: Mesh };
type Demo = (typeof DEMO_MODELS)[number];

const METHODS: { value: BlueprintMethod; label: string; about: string }[] = [
  { value: "slotted", label: "Slotted", about: "Cross sections front to back and side to side that slot together like an egg crate." },
  { value: "stacked", label: "Stacked", about: "Level layers, stacked with short pen posts between them." },
  { value: "radial", label: "Radial", about: "Fins standing around the centre, held by level rings they slot into." },
  { value: "unfold", label: "Unfold", about: "A simpler model unfolded into flat nets, like papercraft: fold them and weld edges with the same number." },
];
const LABEL_NAMES: Record<LabelId, string> = { roll: "Roll", "48x48": "48 x 48", "48x30": "48 x 30", hp6: "36 x 12" };
const accept = MODEL_TYPES.map((t) => `.${t}`).join(",");

/** The piece a label belongs to: page ids are the piece id, or "A1-2" for its second tile. */
export const pagePart = (page: Page, ids: string[]) => ids.find((id) => page.id === id || page.id.startsWith(`${id}-`)) ?? null;

export function BlueprintTool({
  printer, state, onPrint, leftoverFor, onSave, onEdit,
}: {
  printer: PrinterId;
  state: ConnectionState;
  onPrint: (design: Design, pages?: string) => void;
  leftoverFor?: (design: Design) => string | undefined;
  onSave: (design: Design) => void;
  onEdit: (design: Design) => void;
}) {
  const [model, setModel] = useState<Model | null>(null);
  // Settings live in the address (?b=...), so a reload or a shared link keeps them.
  const [{ demo: startDemo, ...startSettings }] = useState(readBlueprintFromUrl);
  const [settings, setSettings] = useState<BlueprintSettings>(startSettings);
  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sheetsRef = useRef<HTMLDivElement>(null);
  const sheets = useElementSize(sheetsRef);
  const { result: pages } = useRenderedDesign(blueprint?.design ?? null);
  const set = (patch: Partial<BlueprintSettings>) => setSettings((s) => ({ ...s, ...patch }));

  // The HP6-C only takes its own labels; the PM290 never does.
  const label: LabelId = printer === "hp6" ? "hp6" : settings.label === "hp6" ? "roll" : settings.label ?? "roll";

  function loadDemo(name: Demo) {
    try {
      setModel({ name, mesh: demoModel(name) });
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => loadDemo((DEMO_MODELS as readonly string[]).includes(startDemo) ? (startDemo as Demo) : "duck"), []);

  // A loaded file cannot go in the address; demos and every setting do.
  useEffect(() => {
    const demo = model && (DEMO_MODELS as readonly string[]).includes(model.name) ? model.name : DEFAULTS.demo;
    writeBlueprintToUrl({ ...settings, demo });
  }, [settings, model]);

  // Cutting can take a moment on big models: wait for the settings to settle.
  useEffect(() => {
    if (!model) return;
    const timer = setTimeout(() => {
      try {
        setBlueprint(makeBlueprint(model.mesh, { ...settings, label }));
        setError(null);
      } catch (e) {
        setError(errorText(e));
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [model, settings, label]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      setModel({ name: file.name, mesh: loadModel(file.name, new Uint8Array(await file.arrayBuffer())) });
      setSelected(null);
    } catch (e) {
      setError(`Could not read ${file.name}: ${errorText(e)}`);
    }
  }

  const parts = blueprint?.parts ?? [];
  const ids = parts.map((p) => p.id);
  const design = blueprint?.design;
  const widthMm = design?.size.widthMm ?? 48;
  const scale = Math.min(4, Math.max(1, (sheets.width - 80) / (2 * widthMm)));
  const rollCm = design && pages ? pages.reduce((sum, p) => sum + p.height / DOTS_PER_MM, 0) / 10 : 0;
  const labels = design?.pages.length ?? 0;
  const dims = blueprint?.sizeMm.map((v) => Math.round(v)).join(" x ");
  const about = METHODS.find((m) => m.value === settings.method)?.about;

  return (
    <div className="main bp-main">
      <div className="view3d">
        <ModelView mesh={blueprint?.mesh ?? null} parts={parts} selected={selected} frame={`${model?.name}:${dims}`} />
        <div className="hud">
          <span className="chip dark">{model?.name ?? "no model"}</span>
          {dims && <span className="chip">{dims} mm</span>}
          <span className="chip">{parts.length} {settings.method === "unfold" ? "nets" : "pieces"}</span>
          <span className="chip">{labels} labels</span>
        </div>
        <div className="legend">
          <span className="chip">drag to orbit, scroll to zoom</span>
          {selected && <span className="chip on">{selected} selected</span>}
          <span className="chip">pen line {settings.penMm} mm</span>
        </div>
      </div>

      <div className="mat-wrap">
        <div className="mat grid sheets" ref={sheetsRef} style={{ backgroundSize: gridSize(scale) }} onClick={() => setSelected(null)}>
          {error && <p className="empty-card warn">{error}</p>}
          {design && pages?.length === design.pages.length && design.pages.map((page, i) => {
            const part = pagePart(page, ids);
            return (
              <button
                type="button"
                key={page.id}
                className={`strip paper${part && part === selected ? " sel" : ""}`}
                style={{ transform: `rotate(${TILTS[i % TILTS.length]}deg)` }}
                onClick={(event) => { event.stopPropagation(); setSelected(part); }}
                title={page.name}
              >
                <Bits page={pages[i]} pxPerMm={scale} />
              </button>
            );
          })}
        </div>
        <div className="mat-hud spread">
          <span>{labels} labels · {label === "roll" ? `${widthMm} mm wide · ${rollCm.toFixed(0)} cm of roll` : `${LABEL_NAMES[label]} mm each`}</span>
          <span>click a label to find it</span>
        </div>
      </div>

      <aside className="side right">
        <div className="side-scroll">
          <Section title="Model">
            <Seg label="Model" columns={3} value={DEMO_MODELS.includes(model?.name as Demo) ? model!.name : ""} onChange={(name) => { loadDemo(name as Demo); setSelected(null); }}
              options={DEMO_MODELS.map((name) => ({ value: name, label: name[0].toUpperCase() + name.slice(1) }))} />
            <button type="button" className="btn small" onClick={() => fileInput.current?.click()}>Open a 3D model</button>
            <p className="hint">STL, OBJ, GLB, glTF or VOX. Z or Y up.</p>
            <input ref={fileInput} type="file" accept={accept} hidden aria-label="3D model file" onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
          </Section>
          <Section title="Real size">
            <Seg label="Size sets" value={settings.sizeBy ?? "largest"} onChange={(sizeBy) => set({ sizeBy })}
              options={[{ value: "largest", label: "Largest side" }, { value: "height", label: "Height" }]} />
            <Slider label={settings.sizeBy === "height" ? "Height" : "Largest side"} value={settings.sizeMm ?? 120} min={20} max={400} step={5} onChange={(sizeMm) => set({ sizeMm })} format={(v) => `${v} mm`} />
            {dims && <p className="hint">Finished model: {dims} mm (width x depth x height).</p>}
          </Section>
          <Section title="Labels">
            <Seg label="Labels" value={label} onChange={(next) => set({ label: next })}
              options={(Object.keys(BLUEPRINT_LABELS) as LabelId[]).map((id) => ({ value: id, label: LABEL_NAMES[id], disabled: BLUEPRINT_LABELS[id].printer !== printer }))} />
            <p className="hint">{label === "roll" ? "Each piece gets a label as long as it needs." : `Pieces bigger than one ${LABEL_NAMES[label]} mm label are split over several, with marks to line them up.`}</p>
          </Section>
          <Section title="Cut into">
            <Seg label="Cut into" columns={4} value={settings.method} onChange={(method) => { set({ method }); setSelected(null); }}
              options={METHODS.map(({ value, label: name }) => ({ value, label: name }))} />
            <p className="hint">{about}</p>
            {settings.method === "slotted" && (
              <div className="grid2">
                <Slider label="Across" value={settings.slicesX ?? 2} min={1} max={8} onChange={(slicesX) => set({ slicesX })} format={(v) => `${v} ${v === 1 ? "piece" : "pieces"}`} />
                <Slider label="Deep" value={settings.slicesY ?? 2} min={1} max={8} onChange={(slicesY) => set({ slicesY })} format={(v) => `${v} ${v === 1 ? "piece" : "pieces"}`} />
              </div>
            )}
            {settings.method === "stacked" && (
              <Slider label="Layers" value={settings.layers ?? 8} min={2} max={40} onChange={(layers) => set({ layers })} />
            )}
            {settings.method === "radial" && (
              <div className="grid2">
                <Slider label="Fins" value={settings.fins ?? 6} min={2} max={24} onChange={(fins) => set({ fins })} />
                <Slider label="Rings" value={settings.rings ?? 2} min={1} max={12} onChange={(rings) => set({ rings })} />
              </div>
            )}
            {settings.method === "unfold" && (
              <Slider label="Faces" value={settings.faces ?? 0} min={0} max={300} step={10} onChange={(faces) => set({ faces })}
                format={(v) => (v ? String(v) : "auto: fit the labels")} />
            )}
          </Section>
          <Section title="Fill each piece">
            <Seg label="Fill each piece" value={settings.fill} onChange={(fill) => set({ fill })}
              options={[{ value: "outline", label: "Outline" }, { value: "solid", label: "Solid" }, { value: "ribs", label: "Ribs", disabled: settings.method === "unfold" }]} />
            {settings.method === "unfold" && settings.fill === "ribs" && <p className="hint">Nets have no ribs: their faces are drawn as outlines.</p>}
            <Slider label="Pen line" value={settings.penMm} min={0.4} max={3} step={0.1} onChange={(penMm) => set({ penMm: Math.round(penMm * 10) / 10 })} format={(v) => `${v.toFixed(1)} mm`} />
            {settings.fill === "ribs" && <Slider label="Rib spacing" value={settings.ribSpacingMm ?? 8} min={2} max={30} onChange={(ribSpacingMm) => set({ ribSpacingMm })} format={(v) => `${v} mm`} />}
          </Section>
          {blueprint && blueprint.assembly.length > 0 && (
            <Section title="Assemble">
              <ol className="steps">
                {blueprint.assembly.map((step) => (
                  <li key={step.step} className="step">
                    <b>{step.step}</b>
                    <span>{withPartCodes(step.text, ids, setSelected)}</span>
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </div>
        {design && (
          <PrintBar state={state} printLabel={`Print ${labels} label${labels === 1 ? "" : "s"}`} pageCount={design.pages.length} leftover={leftoverFor?.(design)} onPrint={(pages) => onPrint(design, pages)} onSave={() => onSave(design)}>
            <button type="button" className="btn wide" onClick={() => onEdit(design)}>Edit the labels</button>
          </PrintBar>
        )}
      </aside>
    </div>
  );
}

/** Piece ids in a step become small tags you can click to find the piece. */
function withPartCodes(text: string, ids: string[], select: (id: string) => void) {
  if (!ids.length) return text;
  const pattern = new RegExp(`\\b(${[...ids].sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "g");
  return text.split(pattern).map((chunk, i) =>
    i % 2 ? <code key={i} onClick={() => select(chunk)}>{chunk}</code> : <Fragment key={i}>{chunk}</Fragment>,
  );
}
