// Label designer: add things on the left, edit on the mat, settings on the right.
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import type { Design, PrinterId } from "inkless";
import type { History, HistoryAction } from "../state/history";
import {
  ELEMENT_ICONS, SIZE_PRESETS, addElement, addPage, elementDetail, elementName, moveLayer, newElement, pageSize,
  removeElement, removePage, retarget, setLength, updateElement, type AddKind,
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

export function LabelDesigner({
  history, dispatch, pageIndex, setPageIndex, selection, setSelection, marks, footer,
}: {
  history: History;
  dispatch: (action: HistoryAction) => void;
  pageIndex: number;
  setPageIndex: (index: number) => void;
  selection: string | null;
  setSelection: (id: string | null) => void;
  marks: Mark[];
  footer: ReactNode;
}) {
  const design = history.present;
  const page = design.pages[pageIndex] ?? design.pages[0];
  const size = pageSize(design, page);
  const element = page.elements.find((el) => el.id === selection) ?? null;
  const fileInput = useRef<HTMLInputElement>(null);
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
    setSelection(el.id);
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
    setSelection(el.id);
  }

  function onKeyDown(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select")) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z") {
      dispatch({ type: event.shiftKey ? "redo" : "undo" });
    } else if (mod && event.key.toLowerCase() === "y") {
      dispatch({ type: "redo" });
    } else if (element && (event.key === "Delete" || event.key === "Backspace")) {
      set(removeElement(design, pageIndex, element.id));
      setSelection(null);
    } else if (element && event.key.startsWith("Arrow")) {
      const step = event.shiftKey ? 5 : 0.5;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      set(updateElement(design, pageIndex, element.id, { x: element.x + dx, y: element.y + dy }), `${element.id}:nudge`);
    } else if (event.key === "Escape") {
      setSelection(null);
    } else return;
    event.preventDefault();
  }

  const layers = [...page.elements].reverse();
  const presets = SIZE_PRESETS[design.printer];
  const preset = presets.includes(size.h) ? size.h : 0;
  return (
    <div className="main label-main" tabIndex={-1} onKeyDown={onKeyDown}>
      <aside className="side">
        <Section title="Add">
          <div className="tools">
            {ADD.map(({ kind, label }) => (
              <button type="button" key={kind} className="tool" onClick={() => add(kind)}>
                <Icon name={kind} />
                {label}
              </button>
            ))}
          </div>
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
        </Section>
        <Section title="Layers" className="layers-section">
          <div className="layers" role="listbox" aria-label="Layers">
            {layers.length === 0 && <p className="hint">Nothing on this label yet.</p>}
            {layers.map((el) => (
              <div
                key={el.id}
                role="option"
                aria-selected={el.id === selection}
                className={`layer${el.id === selection ? " sel" : ""}`}
                onClick={() => setSelection(el.id)}
              >
                <span className="ic">{ELEMENT_ICONS[el.type]}</span>
                <span className="name">{elementName(el)}</span>
                <small>{elementDetail(el)}</small>
                {el.id === selection && (
                  <span className="layer-actions">
                    <button type="button" aria-label="Bring forward" onClick={() => set(moveLayer(design, pageIndex, el.id, 1))}><Icon name="up" /></button>
                    <button type="button" aria-label="Send back" onClick={() => set(moveLayer(design, pageIndex, el.id, -1))}><Icon name="down" /></button>
                    <button type="button" aria-label="Delete" onClick={() => { set(removeElement(design, pageIndex, el.id)); setSelection(null); }}><Icon name="trash" /></button>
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
                <button type="button" key={p.id} className={i === pageIndex ? "on" : undefined} onClick={() => { setPageIndex(i); setSelection(null); }}>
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
      />

      <aside className="side right">
        <div className="side-scroll">
          <Properties
            design={design}
            pageIndex={pageIndex}
            element={element}
            onChange={set}
            onReplaceImage={() => { replacing.current = true; fileInput.current?.click(); }}
          />
          <BurnControl design={design} onChange={set} />
        </div>
        {footer}
      </aside>
    </div>
  );
}
