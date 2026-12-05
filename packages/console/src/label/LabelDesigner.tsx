// Label designer: add things on the left, edit on the mat, settings on the right.
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Design, PrinterId } from "inkless";
import type { History, HistoryAction } from "../state/history";
import {
  ELEMENT_ICONS, SIZE_PRESETS, addElement, addPage, elementDetail, elementName, moveLayer, newElement, pageSize,
  alignElements, moveElements, removeElements, removePage, retarget, setLength, updateElement, type AddKind, type Edge,
} from "../state/design";
import { imageAspect, readFileAsDataUrl } from "../kit";
import { Icon, NumField, Section, Seg } from "../ui/controls";
import { LabelCanvas, type Mark } from "./LabelCanvas";
import { BurnControl, Properties } from "./Properties";

const ADD: { kind: AddKind; label: string }[] = [
  { kind: "text", label: "Text" },
  { kind: "image", label: "Image" },
  { kind: "shape", label: "Shape" },
  { kind: "qr", label: "QR" },
  { kind: "barcode", label: "Barcode" },
  { kind: "line", label: "Line" },
];

const ALIGN: { edge: Edge; label: string }[] = [
  { edge: "left", label: "Left" }, { edge: "center", label: "Center" }, { edge: "right", label: "Right" },
  { edge: "top", label: "Top" }, { edge: "middle", label: "Middle" }, { edge: "bottom", label: "Bottom" },
];

export function LabelDesigner({
  history, dispatch, pageIndex, setPageIndex, selection, setSelection, marks, footer, start,
}: {
  history: History;
  dispatch: (action: HistoryAction) => void;
  pageIndex: number;
  setPageIndex: (index: number) => void;
  selection: string[];
  setSelection: (ids: string[]) => void;
  marks: Mark[];
  footer: ReactNode;
  /** first thing in the left panel (the label's format) */
  start?: ReactNode;
}) {
  const design = history.present;
  const page = design.pages[pageIndex] ?? design.pages[0];
  const size = pageSize(design, page);
  const chosen = page.elements.filter((el) => selection.includes(el.id));
  const element = chosen.length === 1 ? chosen[0] : null;
  const fileInput = useRef<HTMLInputElement>(null);
  const [pen, setPen] = useState<number | null>(null); // pen width in mm while drawing
  const replacing = useRef(false);
  const set = (next: Design, key?: string) => dispatch({ type: "set", design: next, key });

  function add(kind: AddKind) {
    if (kind === "image") {
      replacing.current = false;
      fileInput.current?.click();
      return;
    }
    const el = newElement(kind, size);
    set(addElement(design, pageIndex, el));
    setSelection([el.id]);
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    const src = await readFileAsDataUrl(file);
    const aspect = await imageAspect(src).catch(() => 1);
    if (replacing.current && element?.type === "image") {
      set(updateElement(design, pageIndex, element.id, { src, h: Math.round((element.w / aspect) * 10) / 10 }));
      return;
    }
    const el = newElement("image", size, { src, aspect });
    set(addElement(design, pageIndex, el));
    setSelection([el.id]);
  }

  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select")) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z") {
      dispatch({ type: event.shiftKey ? "redo" : "undo" });
    } else if (mod && event.key.toLowerCase() === "y") {
      dispatch({ type: "redo" });
    } else if (mod && event.key.toLowerCase() === "a") {
      setSelection(page.elements.map((el) => el.id));
    } else if (chosen.length && (event.key === "Delete" || event.key === "Backspace")) {
      set(removeElements(design, pageIndex, selection));
      setSelection([]);
    } else if (chosen.length && event.key.startsWith("Arrow")) {
      const step = event.shiftKey ? 5 : 0.5;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      set(moveElements(design, pageIndex, selection, dx, dy), `${selection.join()}:nudge`);
    } else if (event.key === "Escape") {
      setSelection([]);
      setPen(null);
    } else return;
    event.preventDefault();
  }

  const layers = [...page.elements].reverse();
  const presets = SIZE_PRESETS[design.printer];
  const preset = presets.includes(size.h) ? size.h : 0;
  return (
    <div className="main label-main" tabIndex={-1} onKeyDown={onKeyDown}>
      <aside className="side">
        {start}
        <Section title="Add">
          <div className="tools">
            {ADD.map(({ kind, label }) => (
              <button type="button" key={kind} className="tool" onClick={() => { setPen(null); add(kind); }}>
                <Icon name={kind} />
                {label}
              </button>
            ))}
            <button type="button" className={`tool${pen !== null ? " on" : ""}`} aria-pressed={pen !== null}
              onClick={() => { setPen(pen === null ? 0.5 : null); setSelection([]); }}>
              <Icon name="draw" />
              Draw
            </button>
          </div>
          {pen !== null && (
            <>
              <NumField label="Pen" unit="mm" step={0.1} min={0.1} max={5} value={pen} onChange={setPen} />
              <p className="hint">Draw on the label. Press Esc or Draw again to stop.</p>
            </>
          )}
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
        </Section>
        <Section title="Layers" className="layers-section">
          <div className="layers" role="listbox" aria-label="Layers">
            {layers.length === 0 && <p className="hint">Nothing on this label yet.</p>}
            {layers.map((el) => (
              <div
                key={el.id}
                role="option"
                aria-selected={selection.includes(el.id)}
                className={`layer${selection.includes(el.id) ? " sel" : ""}`}
                onClick={(event) => setSelection(event.shiftKey || event.metaKey || event.ctrlKey
                  ? (selection.includes(el.id) ? selection.filter((id) => id !== el.id) : [...selection, el.id])
                  : [el.id])}
              >
                <span className="ic">{ELEMENT_ICONS[el.type]}</span>
                <span className="name">{elementName(el)}</span>
                <small>{elementDetail(el)}</small>
                {element?.id === el.id && (
                  <span className="layer-actions">
                    <button type="button" aria-label="Bring forward" onClick={() => set(moveLayer(design, pageIndex, el.id, 1))}><Icon name="up" /></button>
                    <button type="button" aria-label="Send back" onClick={() => set(moveLayer(design, pageIndex, el.id, -1))}><Icon name="down" /></button>
                    <button type="button" aria-label="Delete" onClick={() => { set(removeElements(design, pageIndex, [el.id])); setSelection([]); }}><Icon name="trash" /></button>
                  </span>
                )}
              </div>
            ))}
          </div>
        </Section>
        <Section title="Label size">
          {design.printer === "hp6" ? (
            <Seg label="Label size" value={0} onChange={() => {}} options={[{ value: 0, label: "36×12 (fixed)" }]} />
          ) : (
            <>
              <Seg
                label="Label size"
                value={preset}
                onChange={(h) => set(setLength(design, pageIndex, h || size.h))}
                options={[...presets.map((h) => ({ value: h, label: `48×${h}` })), { value: 0, label: "Free" }]}
              />
              {preset === 0 && <NumField label="Length" unit="mm" step={1} min={5} max={500} value={size.h} onChange={(h) => set(setLength(design, pageIndex, h), "length")} />}
            </>
          )}
        </Section>
        <Section title={design.pages.length > 1 ? `Labels · ${design.pages.length}` : "Labels"}>
          {design.pages.length > 1 && (
            <div className="pages">
              {design.pages.map((p, i) => (
                <button type="button" key={p.id} className={i === pageIndex ? "on" : undefined} onClick={() => { setPageIndex(i); setSelection([]); }}>
                  {p.name ?? `Label ${i + 1}`}
                </button>
              ))}
            </div>
          )}
          <div className="actions small">
            <button type="button" className="btn small" onClick={() => { set(addPage(design)); setPageIndex(design.pages.length); }}>Add label</button>
            {design.pages.length > 1 && (
              <button type="button" className="btn small" onClick={() => { set(removePage(design, pageIndex)); setPageIndex(Math.max(0, pageIndex - 1)); }}>Remove</button>
            )}
          </div>
        </Section>
      </aside>

      <LabelCanvas
        design={design}
        pageIndex={pageIndex}
        selection={selection}
        onSelect={setSelection}
        preview={(next) => dispatch({ type: "replace", design: next })}
        commit={(from) => dispatch({ type: "commit", from })}
        marks={marks}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        onUndo={() => dispatch({ type: "undo" })}
        onRedo={() => dispatch({ type: "redo" })}
        onSwitchPrinter={(printer: PrinterId) => set(retarget(design, printer).design)}
        pen={pen}
        onDraw={(el) => set(addElement(design, pageIndex, el))}
        onGuides={(guides) => set({ ...design, guides: { ...design.guides, ...guides } }, "guides")}
      />

      <aside className="side right">
        <div className="side-scroll">
          {chosen.length > 0 && (
            <Section title={chosen.length > 1 ? "Align together" : "Align on the label"}>
              <div className="align">
                {ALIGN.map(({ edge, label }) => (
                  <button type="button" key={edge} className="btn small" onClick={() => set(alignElements(design, pageIndex, selection, edge, size, design.guides?.marginMm ?? 0))}>{label}</button>
                ))}
              </div>
            </Section>
          )}
          {chosen.length > 1 ? (
            <Section title={`${chosen.length} selected`}>
              <p className="hint">Arrows move them together, Delete removes them. Shift-click or drag a box to change the selection.</p>
              <div className="actions small">
                <button type="button" className="btn small" onClick={() => { set(removeElements(design, pageIndex, selection)); setSelection([]); }}>Delete {chosen.length}</button>
              </div>
            </Section>
          ) : <Properties
            design={design}
            pageIndex={pageIndex}
            element={element}
            onChange={set}
            onReplaceImage={() => { replacing.current = true; fileInput.current?.click(); }}
          />}
          <BurnControl design={design} onChange={set} />
        </div>
        {footer}
      </aside>
    </div>
  );
}
