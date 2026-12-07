// The cutting mat: the label at real scale as the 1-bit result, with a box per
// element on top to select, move, resize and rotate.
import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DOTS_PER_MM, type Design, type Element, type PrinterId, type RenderedPage } from "inkless";
import { useElementSize, useCompact, useRenderedPage } from "../shared";
import { Bits, Icon, gridSize } from "../ui";
import { PRINTER_NAMES, elementsInRect, freehandElement, moveElements, pageSize, retarget, snapTo, updateElement, type Size } from "../state";
import type { Guides } from "inkless";

export type Mark = { id: string; text: string };

const ACTUAL = 96 / 25.4; // CSS pixels per real millimetre
const CARDS_SPACE = 150;
const round = (v: number) => Math.round(v * 10) / 10;

type Handle = "nw" | "ne" | "sw" | "se";
type Drag = { mode: "move" | "rotate" | Handle; id: string; ids: string[]; from: Design; el: Element; start: { x: number; y: number }; moved: boolean };
type Box = { x: number; y: number; w: number; h: number };

export function LabelCanvas({
  design, pageIndex, selection, onSelect, preview, commit, marks, canUndo, canRedo, onUndo, onRedo, onSwitchPrinter, pen, onDraw, onGuides,
}: {
  design: Design;
  pageIndex: number;
  selection: string[];
  onSelect: (ids: string[]) => void;
  preview: (design: Design) => void;
  commit: (from: Design) => void;
  marks: Mark[];
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSwitchPrinter: (printer: PrinterId) => void;
  /** pen width in mm while the Draw tool is on */
  pen: number | null;
  onDraw: (el: Element) => void;
  onGuides: (guides: Guides) => void;
}) {
  const guides = design.guides ?? {};
  const gridMm = guides.gridMm ?? 1;
  const snap = guides.snap ? gridMm : undefined;
  const [stroke, setStroke] = useState<{ x: number; y: number }[] | null>(null);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const matRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const mat = useElementSize(matRef);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [drag, setDrag] = useState<Drag | null>(null);
  const page = design.pages[pageIndex] ?? design.pages[0];
  const size = pageSize(design, page);
  const { result: rendered, error } = useRenderedPage(design, pageIndex);

  // Room around the label: the hud on top, the size notes, and on a desk the other printers' cards below.
  const compact = useCompact();
  const room = compact ? { x: 40, y: 110, top: 70, bottom: 40, cards: 0 } : { x: 140, y: 90, top: 56, bottom: 0, cards: CARDS_SPACE };
  const fit = Math.max(1, Math.min((mat.width - room.x) / size.w, (mat.height - room.y - room.cards) / size.h, 24));
  const scale = zoom === "fit" ? fit : zoom;
  const paper = { w: size.w * scale, h: size.h * scale };
  const stage = { w: Math.max(mat.width, paper.w + room.x), h: Math.max(mat.height, paper.h + room.y + room.cards) };
  const left = Math.round((stage.w - paper.w) / 2);
  const top = Math.round(room.top + Math.max(0, (stage.h - room.top - room.cards - paper.h - room.bottom) / 2));

  const toMm = (event: PointerEvent | ReactPointerEvent) => {
    const rect = overlayRef.current!.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  };

  function startDrag(event: ReactPointerEvent, el: Element, mode: Drag["mode"]) {
    if (event.button) return; // left button or touch only
    event.stopPropagation();
    event.preventDefault();
    const additive = event.shiftKey || event.metaKey || event.ctrlKey;
    if (mode === "move" && additive) {
      onSelect(selection.includes(el.id) ? selection.filter((id) => id !== el.id) : [...selection, el.id]);
      return;
    }
    // Dragging one of several selected elements moves them all.
    const ids = mode === "move" && selection.includes(el.id) ? selection : [el.id];
    if (!selection.includes(el.id) || mode !== "move") onSelect(ids);
    const state: Drag = { mode, id: el.id, ids, from: design, el, start: toMm(event), moved: false };
    setDrag(state);
    const move = (e: PointerEvent) => {
      state.moved = true;
      const p = toMm(e);
      if (state.ids.length > 1) {
        const dx = snap ? snapTo(el.x + p.x - state.start.x, snap) - el.x : p.x - state.start.x;
        const dy = snap ? snapTo(el.y + p.y - state.start.y, snap) - el.y : p.y - state.start.y;
        preview(moveElements(state.from, pageIndex, state.ids, dx, dy));
        return;
      }
      const patch = dragPatch(state, p, e.shiftKey);
      if (snap && state.mode !== "rotate") {
        for (const key of ["x", "y", "w", "h"] as const) if (patch[key] !== undefined) patch[key] = round(snapTo(patch[key]!, snap));
      }
      preview(updateElement(state.from, pageIndex, el.id, patch));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (state.moved) commit(state.from);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  /** Drag on empty space draws a box; everything it touches gets selected. */
  function startMarquee(event: ReactPointerEvent) {
    if (event.button || !overlayRef.current) return;
    const keep = event.shiftKey || event.metaKey || event.ctrlKey ? selection : [];
    const start = toMm(event);
    let box: Box | null = null;
    const move = (e: PointerEvent) => {
      const p = toMm(e);
      box = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      setMarquee(box);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setMarquee(null);
      const hit = box && box.w + box.h > 0.5 ? elementsInRect(page.elements, box) : [];
      onSelect([...new Set([...keep, ...hit])]);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function startStroke(event: ReactPointerEvent) {
    if (pen === null || event.button) return;
    event.stopPropagation();
    event.preventDefault();
    const points = [toMm(event)];
    setStroke(points);
    const move = (e: PointerEvent) => {
      points.push(toMm(e));
      setStroke([...points]);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setStroke(null);
      const el = freehandElement(points, pen);
      if (el) onDraw(el);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const dots = `${Math.round(size.w * DOTS_PER_MM)} dots`;
  return (
    <div className="mat-wrap">
      <div className="mat" ref={matRef} onPointerDown={startMarquee} data-testid="mat">
        <div
          className="stage grid"
          style={{
            width: stage.w,
            height: stage.h,
            backgroundSize: gridSize(scale),
            backgroundPosition: `${left}px ${top}px`,
          }}
        >
          <div className="paper label" style={{ left, top, width: paper.w, height: paper.h }}>
            {rendered && rendered.width === Math.round(size.w * DOTS_PER_MM) && rendered.height === Math.round(size.h * DOTS_PER_MM) && <Bits page={rendered} pxPerMm={scale} />}
            {guides.showGrid && <div className="label-grid" style={{ backgroundSize: `${gridMm * scale}px ${gridMm * scale}px` }} />}
            {!!guides.marginMm && (
              <div className="margin-box" style={{ inset: guides.marginMm * scale }} />
            )}
            <span className="dim above">{size.w} mm · {dots}</span>
            <span className="dim beside">{size.h} mm</span>
            <div className={`overlay${pen !== null ? " drawing" : ""}`} ref={overlayRef} onPointerDown={startStroke}>
              {stroke && pen !== null && (
                <svg className="stroke" width={paper.w} height={paper.h} aria-hidden="true">
                  <polyline points={stroke.map((p) => `${p.x * scale},${p.y * scale}`).join(" ")} strokeWidth={Math.max(1, pen * scale)} />
                </svg>
              )}
              {marquee && (
                <div className="marquee" style={{ left: marquee.x * scale, top: marquee.y * scale, width: marquee.w * scale, height: marquee.h * scale }} />
              )}
              {pen === null && page.elements.map((el) => (
                <ElementBox
                  key={el.id}
                  el={el}
                  scale={scale}
                  selected={selection.includes(el.id)}
                  single={selection.length === 1}
                  doing={drag?.id === el.id ? drag.mode : null}
                  mark={marks.find((m) => m.id === el.id)?.text}
                  onPointerDown={startDrag}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="mat-hud">
        <button type="button" className={`hud-btn${guides.showGrid ? " on" : ""}`} aria-pressed={!!guides.showGrid} onClick={() => onGuides({ showGrid: !guides.showGrid })}>Grid</button>
        <select className="hud-select" aria-label="Grid size" value={gridMm} onChange={(e) => onGuides({ gridMm: Number(e.target.value) })}>
          {[0.5, 1, 2, 5, 10].map((mm) => <option key={mm} value={mm}>{mm} mm</option>)}
        </select>
        <button type="button" className={`hud-btn${guides.snap ? " on" : ""}`} aria-pressed={!!guides.snap} onClick={() => onGuides({ snap: !guides.snap })}>Snap</button>
        <label className="hud-field">Margin
          <input type="number" min={0} max={10} step={0.5} value={guides.marginMm ?? 0} onChange={(e) => onGuides({ marginMm: Math.max(0, Number(e.target.value) || 0) })} /> mm
        </label>
        <button type="button" className="icon-btn" aria-label="Undo" disabled={!canUndo} onClick={onUndo}><Icon name="undo" /></button>
        <button type="button" className="icon-btn" aria-label="Redo" disabled={!canRedo} onClick={onRedo}><Icon name="redo" /></button>
        {error && <span className="warn">{error}</span>}
      </div>
      <FitCards design={design} pageIndex={pageIndex} rendered={rendered} onSwitch={onSwitchPrinter} />
      <div className="zoom">
        <button type="button" className={zoom === "fit" ? "on" : undefined} onClick={() => setZoom("fit")}>fit</button>
        <button type="button" className={zoom === ACTUAL ? "on" : undefined} onClick={() => setZoom(ACTUAL)}>actual size</button>
        <button type="button" aria-label="Zoom out" onClick={() => setZoom(Math.max(1, scale / 1.25))}>−</button>
        <button type="button" aria-label="Zoom in" onClick={() => setZoom(Math.min(40, scale * 1.25))}>+</button>
      </div>
    </div>
  );
}

/** New box for an element while it is dragged by its body, a corner or the rotate knob. */
function dragPatch(drag: Drag, p: { x: number; y: number }, shift: boolean): Partial<Element> {
  const { el, start } = drag;
  if (drag.mode === "move") return { x: round(el.x + p.x - start.x), y: round(el.y + p.y - start.y) };
  const cx = el.x + el.w / 2;
  const cy = el.y + el.h / 2;
  if (drag.mode === "rotate") {
    const angle = (Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 90;
    const snapped = Math.round(angle / (shift ? 15 : 1)) * (shift ? 15 : 1);
    return { rotation: ((snapped % 360) + 360) % 360 };
  }
  // Resize in the element's own (rotated) frame, keeping the opposite corner still.
  const sx = drag.mode.includes("e") ? 1 : -1;
  const sy = drag.mode.includes("s") ? 1 : -1;
  const rad = ((el.rotation ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const fixed = { x: cx + cos * (-sx * el.w / 2) - sin * (-sy * el.h / 2), y: cy + sin * (-sx * el.w / 2) + cos * (-sy * el.h / 2) };
  const dx = p.x - fixed.x;
  const dy = p.y - fixed.y;
  const line = el.type === "shape" && el.shape === "line";
  let w = Math.max(1, sx * (dx * cos + dy * sin));
  let h = line ? el.h : Math.max(1, sy * (-dx * sin + dy * cos));
  if (el.type === "qr" || (shift && !line)) {
    const ratio = el.type === "qr" ? 1 : el.w / el.h || 1;
    w = Math.max(w, h * ratio);
    h = w / ratio;
  }
  const ncx = fixed.x + cos * (sx * w / 2) - sin * (sy * h / 2);
  const ncy = fixed.y + sin * (sx * w / 2) + cos * (sy * h / 2);
  return { w: round(w), h: round(h), x: round(ncx - w / 2), y: round(ncy - h / 2) };
}

const MIN_HIT = 10;
const DOING: Record<Drag["mode"], string> = { move: "moving", rotate: "rotating", nw: "resizing", ne: "resizing", sw: "resizing", se: "resizing" };

function ElementBox({
  el, scale, selected, single, doing, mark, onPointerDown,
}: {
  el: Element;
  scale: number;
  selected: boolean;
  single: boolean;
  doing: Drag["mode"] | null;
  mark?: string;
  onPointerDown: (event: ReactPointerEvent, el: Element, mode: Drag["mode"]) => void;
}) {
  // Lines have no height; give every box enough area to grab.
  const w = Math.max(el.w * scale, MIN_HIT);
  const h = Math.max(el.h * scale, MIN_HIT);
  const style = {
    left: (el.x + el.w / 2) * scale - w / 2,
    top: (el.y + el.h / 2) * scale - h / 2,
    width: w,
    height: h,
    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
  };
  return (
    <div
      className={`box${selected ? " sel" : ""}`}
      style={style}
      data-id={el.id}
      onPointerDown={(event) => onPointerDown(event, el, "move")}
    >
      {selected && single && (["nw", "ne", "sw", "se"] as const).map((handle) => (
        <i key={handle} className={`handle ${handle}`} onPointerDown={(event) => onPointerDown(event, el, handle)} />
      ))}
      {selected && single && <i className="handle rotate" title="Rotate" onPointerDown={(event) => onPointerDown(event, el, "rotate")} />}
      {doing && <span className="tag-note you">You · {DOING[doing]}</span>}
      {mark && !doing && <span className="tag-note agent">{mark}</span>}
    </div>
  );
}

const ALL_PRINTERS: PrinterId[] = ["pm290", "hp6", "jd166"];

/** Small 1-bit preview of how the design lands on another printer. */
function FitCard({ design, pageIndex, target, onSwitch }: { design: Design; pageIndex: number; target: PrinterId; onSwitch: (printer: PrinterId) => void }) {
  const moved = useMemo(() => retarget(design, target), [design, target]);
  const { result: otherPage } = useRenderedPage(moved.design, Math.min(pageIndex, moved.design.pages.length - 1));
  const cardScale = (s: Size) => Math.min(144 / s.w, 60 / s.h);
  const there = pageSize(moved.design, moved.design.pages[Math.min(pageIndex, moved.design.pages.length - 1)]);
  return (
    <button type="button" className="fit" onClick={() => onSwitch(target)} title={`Move this design to the ${PRINTER_NAMES[target]}`}>
      {otherPage && <Bits page={otherPage} pxPerMm={cardScale(there)} className="mini" />}
      <span>{PRINTER_NAMES[target]} · {there.w}×{there.h} mm</span>
      {moved.notes.map((note) => <span key={note} className="warn">{note}</span>)}
      <span className="switch">Switch to {PRINTER_NAMES[target]}</span>
    </button>
  );
}

/** Small 1-bit previews: this printer, and how the design lands on the other ones. */
function FitCards({ design, pageIndex, rendered, onSwitch }: { design: Design; pageIndex: number; rendered: RenderedPage | null; onSwitch: (printer: PrinterId) => void }) {
  const others = ALL_PRINTERS.filter((id) => id !== design.printer);
  const cardScale = (s: Size) => Math.min(144 / s.w, 60 / s.h);
  const here = pageSize(design, design.pages[pageIndex] ?? design.pages[0]);
  return (
    <div className="fits" onPointerDown={(event) => event.stopPropagation()}>
      <div className="fit">
        {rendered && <Bits page={rendered} pxPerMm={cardScale(here)} className="mini" />}
        <span>{PRINTER_NAMES[design.printer]} · 1-bit preview</span>
      </div>
      {others.map((other) => (
        <FitCard key={other} design={design} pageIndex={pageIndex} target={other} onSwitch={onSwitch} />
      ))}
    </div>
  );
}
