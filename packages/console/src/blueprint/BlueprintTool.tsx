// Blueprint: a 3D model cut into flat pieces, printed on labels, traced with a 3D pen.
import { Fragment, useEffect, useRef, useState } from "react";
import { LABELS as BLUEPRINT_LABELS, DEMO_MODELS, MODEL_TYPES, buildModel, demoModel, loadBuilder, loadModel, makeBlueprint } from "inkless/blueprint";
import {
  DOTS_PER_MM,
  type Blueprint, type BlueprintMethod, type BlueprintSettings, type BuildDoc, type Design, type LabelId, type Mesh, type Page, type PrinterId, type RenderedPage,
} from "inkless";
import { errorText, useElementSize, useCompact, useRenderedDesign, type ConnectionState } from "../shared";
import { ModelView, readBuildFromUrl } from "../scene";
import { Bits, PrintBar, Section, Seg, Slider, gridSize } from "../ui";
import { DEFAULTS, readBlueprintFromUrl, readModelIdFromUrl, writeBlueprintToUrl } from "./urlState";
import { ModelSearch, fetchModel, modelIndex, type GalleryModel, type ModelIndex } from "./ModelSearch";

const TILTS = [-1.5, 1, 2, -2, -1, 1.5];

/** A custom model sent over from the Model tab. */
export type IncomingModel = { name: string; mesh: Mesh; sizeMm: number[]; doc: BuildDoc; rev: number };

/** galleryId and credit are set for a model from the glyphcss/polycss list; sizeMm + buildDoc for one from Model. */
type Model = { name: string; mesh: Mesh; galleryId?: string; credit?: GalleryModel["credit"]; sizeMm?: number[]; buildDoc?: BuildDoc };
type Demo = (typeof DEMO_MODELS)[number];

const METHODS: { value: BlueprintMethod; label: string; about: string }[] = [
  { value: "slotted", label: "Slotted", about: "Cross sections front to back and side to side that slot together like an egg crate." },
  { value: "stacked", label: "Stacked", about: "Level layers, stacked with short pen posts between them." },
  { value: "radial", label: "Radial", about: "Fins standing around the centre, held by level rings they slot into." },
  { value: "unfold", label: "Unfold", about: "A simpler model unfolded into flat nets, like papercraft: fold them and weld edges with the same number." },
  { value: "panels", label: "Panels", about: "Each surface of the model is a flat panel (thin walls print once, skipping edge strips and inner backs), welded edge to edge. Thick volumes add an inner slotted frame." },
];
const LABEL_NAMES: Record<LabelId, string> = { roll: "Roll", "48x48": "48 x 48", "48x30": "48 x 30", hp6: "36 x 12", a4: "A4 (208 x 297)" };
const accept = MODEL_TYPES.map((t) => `.${t}`).join(",");

/**
 * The piece at a spot on a label (mm from its top-left), or its first piece.
 * Packed labels list their pieces; older designs name the piece in the page id ("A1", or "A1-2" for a tile).
 */
export const pagePart = (page: Page, ids: string[], at?: [number, number]) => {
  const parts = page.parts ?? [];
  const hit = at && parts.find((p) => at[0] >= p.x && at[0] <= p.x + p.w && at[1] >= p.y && at[1] <= p.y + p.h);
  return hit?.id ?? parts[0]?.id ?? ids.find((id) => page.id === id || page.id.startsWith(`${id}-`)) ?? null;
};
/** Every piece on a label. */
const pageParts = (page: Page, ids: string[]) => (page.parts?.length ? page.parts.map((p) => p.id) : [pagePart(page, ids)].filter((id): id is string => id !== null));
/** Where the pointer is on a label, in mm. */
const pointerMm = (event: { clientX: number; clientY: number; currentTarget: HTMLElement }, pxPerMm: number): [number, number] => {
  const box = (event.currentTarget.querySelector("canvas") ?? event.currentTarget).getBoundingClientRect();
  return [(event.clientX - box.left) / pxPerMm, (event.clientY - box.top) / pxPerMm];
};

export function BlueprintTool({
  printer, state, incoming = null, onPrint, leftoverFor, onSave, onEdit, onOpenModel,
}: {
  printer: PrinterId;
  state: ConnectionState;
  incoming?: IncomingModel | null;
  onPrint: (design: Design, pages?: string) => void;
  leftoverFor?: (design: Design) => string | undefined;
  onSave: (design: Design) => void;
  onEdit: (design: Design) => void;
  onOpenModel?: (doc?: BuildDoc) => void;
}) {
  const [model, setModel] = useState<Model | null>(null);
  // Settings live in the address (?b=...), so a reload or a shared link keeps them.
  const [{ demo: startDemo, ...startSettings }] = useState(readBlueprintFromUrl);
  const [settings, setSettings] = useState<BlueprintSettings>(startSettings);
  const [blueprint, setBlueprint] = useState<Blueprint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const sheetsRef = useRef<HTMLDivElement>(null);
  const sheets = useElementSize(sheetsRef);
  const lastRev = useRef<number | null>(null);
  const { result: pages } = useRenderedDesign(blueprint?.design ?? null);
  const set = (patch: Partial<BlueprintSettings>) => setSettings((s) => ({ ...s, ...patch }));

  // Each printer only uses its own paper formats.
  const label: LabelId = printer === "hp6"
    ? "hp6"
    : printer === "jd166"
      ? "a4"
      : (settings.label && BLUEPRINT_LABELS[settings.label]?.printer === "pm290" ? settings.label : "roll");

  function loadDemo(name: Demo) {
    try {
      setModel({ name, mesh: demoModel(name) });
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function loadGallery(entry: GalleryModel, list: ModelIndex) {
    setFetching(true);
    try {
      setModel({ name: entry.label, mesh: await fetchModel(entry, list), galleryId: entry.id, credit: entry.credit });
      setSelected(null);
      setHovered(null);
    } catch (e) {
      setError(`Could not fetch ${entry.label}: ${errorText(e)}`);
    } finally {
      setFetching(false);
    }
  }

  // Load an incoming custom build whenever Send to Blueprint fires from the Model tab.
  useEffect(() => {
    if (!incoming || incoming.rev === lastRev.current) return;
    lastRev.current = incoming.rev;
    setModel({ name: incoming.name, mesh: incoming.mesh, sizeMm: incoming.sizeMm, buildDoc: incoming.doc });
    setSelected(null);
    setHovered(null);
    setSettings((s) => ({ ...s, method: "panels" }));
    setError(null);
  }, [incoming]);

  useEffect(() => {
    if (incoming) return;
    // Support legacy ?k= links on /blueprint/ by building the shapes directly into Blueprint.
    const urlBuild = readBuildFromUrl();
    if (urlBuild?.shapes?.length) {
      let alive = true;
      loadBuilder().then((engine) => {
        if (!alive) return;
        const mesh = buildModel(engine, urlBuild);
        setModel({ name: "your model", mesh, sizeMm: mesh.sizeMm, buildDoc: urlBuild });
        setSettings((s) => ({ ...s, method: "panels" }));
      }).catch((e) => alive && setError(errorText(e)));
      return () => { alive = false; };
    }
    loadDemo((DEMO_MODELS as readonly string[]).includes(startDemo) ? (startDemo as Demo) : "duck");
    const listed = readModelIdFromUrl();
    if (listed) modelIndex().then((list) => { const entry = list.models.find((m) => m.id === listed); if (entry) loadGallery(entry, list); });
  }, []);

  // A loaded file cannot go in the address; demos, listed models and every setting do.
  useEffect(() => {
    const demo = model && (DEMO_MODELS as readonly string[]).includes(model.name) ? model.name : DEFAULTS.demo;
    if (model) writeBlueprintToUrl({ ...settings, demo }, model.galleryId ?? null, model.buildDoc ?? null);
  }, [settings, model]);

  // Cutting can take a moment on big models: wait for the settings to settle.
  useEffect(() => {
    if (!model) return;
    const timer = setTimeout(() => {
      try {
        // A custom built model is cut at its real size.
        const real = model.sizeMm && { sizeMm: Math.max(...model.sizeMm), sizeBy: "largest" as const };
        setBlueprint(makeBlueprint(model.mesh, { ...settings, label, ...real }));
        setError(null);
      } catch (e) {
        setError(errorText(e));
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [model, settings, label]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      setModel({ name: file.name, mesh: loadModel(file.name, new Uint8Array(await file.arrayBuffer())) });
      setSelected(null);
      setHovered(null);
    } catch (e) {
      setError(`Could not read ${file.name}: ${errorText(e)}`);
    }
  }

  // On a phone or tablet the model and its labels share the top (model first), and one settings panel shows.
  const compact = useCompact();
  const [view, setView] = useState<"model" | "labels">("model");
  const [panel, setPanel] = useState<"model" | "cut" | "labels">("model");
  const [building, setBuilding] = useState(false);
  const parts = blueprint?.parts ?? [];
  const ids = parts.map((p) => p.id);
  const design = blueprint?.design;
  const widthMm = design?.size.widthMm ?? 48;
  const scale = Math.min(4, Math.max(1, (sheets.width - 80) / (2 * widthMm)));
  const rollCm = design && pages ? pages.reduce((sum, p) => sum + p.height / DOTS_PER_MM, 0) / 10 : 0;
  const labels = design?.pages.length ?? 0;
  const dims = blueprint?.sizeMm.map((v) => Math.round(v)).join(" x ");
  const about = METHODS.find((m) => m.value === settings.method)?.about;

  // How to put it together: a button that opens the steps, never a panel of its own.
  const buildable = !!blueprint && blueprint.assembly.length > 0;
  const helpButton = buildable && (
    <button type="button" className={`chip help-btn${building ? " on" : ""}`} aria-expanded={building} onClick={() => setBuilding(!building)}>How to build it</button>
  );
  const buildSteps = buildable && building && (
    <div className="build-steps" role="dialog" aria-label="How to build it">
      <div className="build-head">
        <h4>How to build it</h4>
        <button type="button" className="btn small" onClick={() => setBuilding(false)}>Close</button>
      </div>
      <ol className="steps">
        {blueprint!.assembly.map((step) => (
          <li key={step.step} className="step">
            <b>{step.step}</b>
            <span>{withPartCodes(step.text, ids, setSelected, setHovered)}</span>
          </li>
        ))}
      </ol>
    </div>
  );

  const modelView = (
    <div className="view3d">
      <ModelView
        mesh={blueprint?.mesh ?? null}
        parts={parts}
        selected={selected}
        hovered={hovered}
        onHoverPart={setHovered}
        onSelectPart={setSelected}
        frame={`${model?.name}:${dims}`}
      />
      <div className="vp-head">
        <div className="hud">
          <span className="chip dark">{model?.name ?? "no model"}</span>
          {dims && <span className="chip">{dims} mm</span>}
          <span className="chip">{parts.length} {settings.method === "unfold" ? "nets" : "pieces"}</span>
          <span className="chip hud-labels">{labels} labels</span>
        </div>
        {!compact && <div className="vp-top">{helpButton}</div>}
      </div>
      <div className="legend">
        <span className="chip">drag to orbit, scroll to zoom</span>
        {hovered ? <span className="chip on">{hovered}</span> : selected && <span className="chip on">{selected} selected</span>}
        <span className="chip">pen line {settings.penMm} mm</span>
      </div>
      {!compact && buildSteps}
    </div>
  );
  const labelSheets = (
    <div className="mat-wrap">
      <div className="mat grid sheets" ref={sheetsRef} style={{ backgroundSize: gridSize(scale) }} onClick={() => setSelected(null)}>
        {error && <p className="empty-card warn">{error}</p>}
        {design && pages?.length === design.pages.length && design.pages.map((page, i) => {
          const part = pagePart(page, ids), here = pageParts(page, ids);
          const on = (id: string | null) => id !== null && here.includes(id);
          return (
            <button
              type="button"
              key={page.id}
              className={`strip paper${on(selected) ? " sel" : ""}${on(hovered) && hovered !== selected ? " hov" : ""}`}
              style={{ transform: `rotate(${TILTS[i % TILTS.length]}deg)` }}
              onClick={(event) => { event.stopPropagation(); setSelected(event.detail ? pagePart(page, ids, pointerMm(event, scale)) : part); }}
              onMouseEnter={(event) => setHovered(pagePart(page, ids, pointerMm(event, scale)))}
              onMouseMove={(event) => { const id = pagePart(page, ids, pointerMm(event, scale)); setHovered((cur) => (cur === id ? cur : id)); }}
              onMouseLeave={() => setHovered((cur) => (on(cur) ? null : cur))}
              onFocus={() => setHovered(part)}
              onBlur={() => setHovered((cur) => (on(cur) ? null : cur))}
              title={page.name}
            >
              <Bits page={pages[i]} pxPerMm={scale} />
            </button>
          );
        })}
      </div>
      <div className="mat-hud spread">
        <span>{labels} labels · {label === "roll" ? `${widthMm} mm wide · ${rollCm.toFixed(0)} cm of roll` : `${LABEL_NAMES[label]} mm each`}</span>
        <span>hover or click a label to find it</span>
      </div>
    </div>
  );
  const modelSection = (
    <Section title="Model" info="Search the built-in models and the ones glyphcss.com and polycss.com share, open your own STL, OBJ, GLB, glTF or VOX file, or build one in the Model tab.">
      <ModelSearch current={model ? model.name[0].toUpperCase() + model.name.slice(1) : "Search models"} demos={DEMO_MODELS} busy={fetching}
        onDemo={(name) => { loadDemo(name as Demo); setSelected(null); setHovered(null); }} onGallery={loadGallery} onOpenFile={() => fileInput.current?.click()} />
      {model?.credit && (
        <p className="hint credit">
          {model.name} by {model.credit.url ? <a href={model.credit.url} target="_blank" rel="noreferrer">{model.credit.by}</a> : model.credit.by}
          {model.credit.license && `, ${model.credit.license}`}
        </p>
      )}
      <input ref={fileInput} type="file" accept={accept} hidden aria-label="3D model file" onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
      {onOpenModel && (
        <button type="button" className="btn wide" onClick={() => onOpenModel(model?.buildDoc)}>
          {model?.buildDoc ? "Edit in Model" : "Build in Model"}
        </button>
      )}
    </Section>
  );
  const sizeSection = model?.sizeMm ? (
    <Section title="Real size">
      <p className="hint">Your model sets the size{dims ? `: ${dims} mm (width x depth x height)` : ""}.</p>
    </Section>
  ) : (
    <Section title="Real size">
      <Seg label="Size sets" value={settings.sizeBy ?? "largest"} onChange={(sizeBy) => set({ sizeBy })}
        options={[{ value: "largest", label: "Largest side" }, { value: "height", label: "Height" }]} />
      <Slider label={settings.sizeBy === "height" ? "Height" : "Largest side"} value={settings.sizeMm ?? 120} min={20} max={400} step={5} onChange={(sizeMm) => set({ sizeMm })} unit="mm" />
      {dims && <p className="hint">Finished model: {dims} mm (width x depth x height).</p>}
    </Section>
  );
  const labelsSection = (
    <Section title="Labels" info={`Pieces share a label wherever there is room. ${label === "roll" ? "A roll label grows as long as it needs; a piece wider than the roll" : `A piece bigger than one ${LABEL_NAMES[label]} mm label`} is split over several. Butt edges: lay the labels paper edge to paper edge and line up the match lines; the blank paper between the prints counts as part of the piece, so there is nothing to cut. Cut line: trim each label on its dashed line and meet the triangles.`}>
      <Seg label="Labels" value={label} onChange={(next) => set({ label: next, marginMm: undefined })}
        options={(Object.keys(BLUEPRINT_LABELS) as LabelId[]).map((id) => ({ value: id, label: LABEL_NAMES[id], disabled: BLUEPRINT_LABELS[id].printer !== printer }))} />
      {BLUEPRINT_LABELS[label].edges && (
        <Seg label="Join split labels" value={settings.join ?? "edge"} onChange={(join) => set({ join })}
          options={[{ value: "edge", label: "Butt edges" }, { value: "cut", label: "Cut line" }]} />
      )}
      <Slider label="Margin" value={settings.marginMm ?? BLUEPRINT_LABELS[label].margin} min={0} max={label === "a4" ? 30 : label === "hp6" ? 3 : 6} step={0.5}
        onChange={(marginMm) => set({ marginMm })} unit="mm" />
    </Section>
  );
  const cutSection = (
    <Section title="Cut into" info={about}>
      <Seg label="Cut into" columns={3} value={settings.method} onChange={(method) => { set({ method }); setSelected(null); setHovered(null); }}
        options={METHODS.map(({ value, label: name }) => ({ value, label: name }))} />
      {(settings.method === "slotted" || settings.method === "panels") && (
        <div className="grid2">
          <Slider label="Across" value={settings.slicesX ?? 2} min={1} max={8} onChange={(slicesX) => set({ slicesX })} />
          <Slider label="Deep" value={settings.slicesY ?? 2} min={1} max={8} onChange={(slicesY) => set({ slicesY })} />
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
          unit={settings.faces ? undefined : "auto"} />
      )}
    </Section>
  );
  const fillSection = (
    <Section title="Fill each piece">
      <Seg label="Fill each piece" value={settings.fill} onChange={(fill) => set({ fill })}
        options={[{ value: "outline", label: "Outline" }, { value: "solid", label: "Solid" }, { value: "ribs", label: "Ribs", disabled: settings.method === "unfold" }]} />
      {settings.method === "unfold" && settings.fill === "ribs" && <p className="hint">Nets have no ribs: their faces are drawn as outlines.</p>}
      <Slider label="Pen line" value={settings.penMm} min={0.4} max={3} step={0.1} onChange={(penMm) => set({ penMm: Math.round(penMm * 10) / 10 })} unit="mm" />
      {settings.fill === "ribs" && <Slider label="Rib spacing" value={settings.ribSpacingMm ?? 8} min={2} max={30} onChange={(ribSpacingMm) => set({ ribSpacingMm })} unit="mm" />}
    </Section>
  );
  const printBar = design && (
    <PrintBar state={state} printLabel={`Print ${labels} label${labels === 1 ? "" : "s"}`} design={design} leftover={leftoverFor?.(design)} onPrint={(pages) => onPrint(design, pages)} onSave={() => onSave(design)}>
      <button type="button" className="btn wide" onClick={() => onEdit(design)}>Edit the labels</button>
    </PrintBar>
  );

  if (compact) {
    // The model fills the top; the labels wait in the corner as a little stack. Tap it to swap.
    return (
      <div className="main bp-main compact" data-view={view}>
        {modelView}
        {view === "labels" && labelSheets}
        <button type="button" className="bp-mini" onClick={() => setView(view === "model" ? "labels" : "model")}
          aria-label={view === "model" ? "Show the labels" : "Show the 3D model"}>
          {view === "model" && pages && <CardStack pages={pages.slice(0, 3)} />}
          <span>{view === "model" ? `${labels} labels` : "3D model"}</span>
        </button>
        <Seg label="Settings" value={panel} onChange={setPanel} options={[
          { value: "model", label: "Model" },
          { value: "cut", label: "Cut" },
          { value: "labels", label: "Labels" },
        ]} />
        <div className="side compact-panel">
          {panel === "model" && <>{modelSection}{sizeSection}</>}
          {panel === "cut" && <>{cutSection}{fillSection}</>}
          {panel === "labels" && labelsSection}
        </div>
        {printBar}
        {helpButton}
        {buildSteps}
      </div>
    );
  }

  return (
    <div className="main bp-main">
      {modelView}
      {labelSheets}
      <aside className="side right">
        <div className="side-scroll">
          {modelSection}
          {sizeSection}
          {labelsSection}
          {cutSection}
          {fillSection}
        </div>
        {printBar}
      </aside>
    </div>
  );
}

const STACK_PX = 62; // px: the longest side of each label in the corner stack

/** The first few labels as a small fanned stack, for the corner of the one-column view. */
function CardStack({ pages }: { pages: RenderedPage[] }) {
  return (
    <span className="card-stack" aria-hidden="true">
      {pages.map((page, i) => {
        const pxPerMm = STACK_PX / (Math.max(page.width, page.height) / DOTS_PER_MM);
        return <Bits key={i} page={page} pxPerMm={pxPerMm} className="paper" style={{ transform: `translate(${(i - 1) * 6}px, ${(1 - i) * 5}px) rotate(${(i - 1) * 7}deg)` }} />;
      })}
    </span>
  );
}

/** Piece ids in a step become small tags you can hover or click to find the piece. */
function withPartCodes(text: string, ids: string[], select: (id: string) => void, hover: (id: string | null) => void) {
  if (!ids.length) return text;
  const pattern = new RegExp(`\\b(${[...ids].sort((a, b) => b.length - a.length).map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "g");
  return text.split(pattern).map((chunk, i) =>
    i % 2 ? (
      <code
        key={i}
        onClick={() => select(chunk)}
        onMouseEnter={() => hover(chunk)}
        onMouseLeave={() => hover(null)}
      >{chunk}</code>
    ) : <Fragment key={i}>{chunk}</Fragment>,
  );
}
