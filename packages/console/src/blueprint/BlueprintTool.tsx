// Blueprint: a 3D model cut into flat pieces, printed on labels, traced with a 3D pen.
import { Fragment, useEffect, useRef, useState } from "react";
import {
  DOTS_PER_MM, demoModel, makeBlueprint, parseObj, parseStl,
  type Blueprint, type BlueprintSettings, type Design, type Mesh, type Page, type PrinterId,
} from "inkless";
import type { ConnectionState } from "../connection";
import { errorText } from "../connections/store";
import { useElementSize, useRenderedDesign } from "../hooks";
import { Bits, gridSize } from "../ui/Bits";
import { NumField, Section, Seg, Slider } from "../ui/controls";
import { PrintBar } from "../ui/PrintBar";
import { ModelView } from "./ModelView";

const DEMO_MODELS = ["rocket", "chair", "dino"] as const;
const TILTS = [-1.5, 1, 2, -2, -1, 1.5];

type Model = { name: string; mesh: Mesh };

/** The piece a label belongs to: page ids are the piece id, or "A1-2" for its second tile. */
export const pagePart = (page: Page, ids: string[]) => ids.find((id) => page.id === id || page.id.startsWith(`${id}-`)) ?? null;

export function BlueprintTool({
  printer, state, onPrint, onSave, onEdit,
}: {
  printer: PrinterId;
  state: ConnectionState;
  onPrint: (design: Design) => void;
  onSave: (design: Design) => void;
  onEdit: (design: Design) => void;
}) {
  const [model, setModel] = useState<Model | null>(null);
  const [settings, setSettings] = useState<BlueprintSettings>({ method: "slotted", fill: "ribs", heightMm: 120, penMm: 1.2, slicesX: 2, slicesY: 2, layers: 8, ribSpacingMm: 8 });
  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sheetsRef = useRef<HTMLDivElement>(null);
  const sheets = useElementSize(sheetsRef);
  const { result: pages } = useRenderedDesign(blueprint?.design ?? null);
  const set = (patch: Partial<BlueprintSettings>) => setSettings((s) => ({ ...s, ...patch }));

  function loadDemo(name: (typeof DEMO_MODELS)[number]) {
    try {
      setModel({ name, mesh: demoModel(name) });
    } catch (e) {
      setError(errorText(e));
    }
  }

  useEffect(() => loadDemo("rocket"), []);

  // Cutting can take a moment on big models: wait for the settings to settle.
  useEffect(() => {
    if (!model) return;
    const timer = setTimeout(() => {
      try {
        setBlueprint(makeBlueprint(model.mesh, { ...settings, printer }));
        setError(null);
      } catch (e) {
        setError(errorText(e));
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [model, settings, printer]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      const mesh = /\.obj$/i.test(file.name) ? parseObj(await file.text()) : parseStl(new Uint8Array(await file.arrayBuffer()));
      setModel({ name: file.name, mesh });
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

  return (
    <div className="main bp-main">
      <div className="view3d">
        <ModelView mesh={blueprint?.mesh ?? null} parts={parts} selected={selected} frame={`${model?.name}:${settings.heightMm}`} />
        <div className="hud">
          <span className="chip dark">{model?.name ?? "no model"}</span>
          <span className="chip">{settings.heightMm} mm tall</span>
          <span className="chip">{parts.length} pieces</span>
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
          <span>{labels} labels · {widthMm} mm wide{printer === "pm290" ? ` · ${rollCm.toFixed(0)} cm of roll` : ""}</span>
          <span>click a label to find it</span>
        </div>
      </div>

      <aside className="side right">
        <div className="side-scroll">
          <Section title="Model">
            <Seg label="Model" value={DEMO_MODELS.includes(model?.name as never) ? model!.name : ""} onChange={(name) => { loadDemo(name as (typeof DEMO_MODELS)[number]); setSelected(null); }}
              options={DEMO_MODELS.map((name) => ({ value: name, label: name[0].toUpperCase() + name.slice(1) }))} />
            <button type="button" className="btn small" onClick={() => fileInput.current?.click()}>Open STL or OBJ</button>
            <input ref={fileInput} type="file" accept=".stl,.obj" hidden onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
          </Section>
          <Section title="Cut into">
            <Seg label="Cut into" value={settings.method} onChange={(method) => set({ method })}
              options={[{ value: "slotted", label: "Slotted" }, { value: "stacked", label: "Stacked" }]} />
            {settings.method === "slotted" ? (
              <div className="grid2">
                <NumField label="Across" step={1} min={1} max={8} value={settings.slicesX} onChange={(slicesX) => set({ slicesX: Math.round(slicesX) })} />
                <NumField label="Deep" step={1} min={1} max={8} value={settings.slicesY} onChange={(slicesY) => set({ slicesY: Math.round(slicesY) })} />
              </div>
            ) : (
              <NumField label="Layers" step={1} min={2} max={40} value={settings.layers} onChange={(layers) => set({ layers: Math.round(layers) })} />
            )}
          </Section>
          <Section title="Fill each piece">
            <Seg label="Fill each piece" value={settings.fill} onChange={(fill) => set({ fill })}
              options={[{ value: "outline", label: "Outline" }, { value: "solid", label: "Solid" }, { value: "ribs", label: "Ribs" }]} />
            <NumField label="Pen line" unit="mm" step={0.1} min={0.4} max={3} value={settings.penMm} onChange={(penMm) => set({ penMm })} />
            {settings.fill === "ribs" && <NumField label="Rib spacing" unit="mm" step={1} min={2} max={30} value={settings.ribSpacingMm} onChange={(ribSpacingMm) => set({ ribSpacingMm })} />}
            <Slider label="Real height" value={settings.heightMm} min={30} max={300} step={5} onChange={(heightMm) => set({ heightMm })} format={(v) => `${v} mm`} />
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
          <PrintBar state={state} printLabel={`Print ${labels} label${labels === 1 ? "" : "s"}`} onPrint={() => onPrint(design)} onSave={() => onSave(design)}>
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
