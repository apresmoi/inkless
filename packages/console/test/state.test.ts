import { normalizeDesign } from "inkless";
import { describe, expect, it } from "vitest";
import { EXAMPLE_DESIGN, type Design } from "inkless";
import { historyReducer, startHistory } from "../src/state/history";
import { addElement, alignElements, elementsInRect, freehandElement, moveElements, moveLayer, newElement, pageSize, removeElements, retarget, setLength, snapTo, updateElement } from "../src/state/design";

const withTitle = (design: Design, title: string) => ({ ...design, title });

describe("history", () => {
  it("undoes and redoes", () => {
    let h = startHistory(EXAMPLE_DESIGN);
    const a = withTitle(EXAMPLE_DESIGN, "a");
    const b = withTitle(EXAMPLE_DESIGN, "b");
    h = historyReducer(h, { type: "set", design: a });
    h = historyReducer(h, { type: "set", design: b });
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toBe(a);
    h = historyReducer(h, { type: "undo" });
    expect(h.present).toBe(EXAMPLE_DESIGN);
    h = historyReducer(h, { type: "redo" });
    expect(h.present).toBe(a);
    expect(h.future).toEqual([b]);
  });

  it("folds edits with the same key into one step, and a drag into one commit", () => {
    let h = startHistory(EXAMPLE_DESIGN);
    h = historyReducer(h, { type: "set", design: withTitle(EXAMPLE_DESIGN, "S"), key: "title" });
    h = historyReducer(h, { type: "set", design: withTitle(EXAMPLE_DESIGN, "Sm"), key: "title" });
    expect(h.past).toHaveLength(1);
    const before = h.present;
    h = historyReducer(h, { type: "replace", design: withTitle(EXAMPLE_DESIGN, "drag 1") });
    h = historyReducer(h, { type: "replace", design: withTitle(EXAMPLE_DESIGN, "drag 2") });
    h = historyReducer(h, { type: "commit", from: before });
    expect(h.past).toHaveLength(2);
    expect(historyReducer(h, { type: "undo" }).present).toBe(before);
  });

  it("drops the redo list on a new edit", () => {
    let h = startHistory(EXAMPLE_DESIGN);
    h = historyReducer(h, { type: "set", design: withTitle(EXAMPLE_DESIGN, "a") });
    h = historyReducer(h, { type: "undo" });
    h = historyReducer(h, { type: "set", design: withTitle(EXAMPLE_DESIGN, "c") });
    expect(h.future).toEqual([]);
  });
});

describe("design edits", () => {
  it("adds elements centred on the label and moves layers", () => {
    const size = pageSize(EXAMPLE_DESIGN, EXAMPLE_DESIGN.pages[0]);
    const el = newElement("text", size);
    expect(el.x + el.w / 2).toBeCloseTo(size.w / 2, 0);
    const d = addElement(EXAMPLE_DESIGN, 0, el);
    expect(d.pages[0].elements.at(-1)).toBe(el);
    const down = moveLayer(d, 0, el.id, -1);
    expect(down.pages[0].elements.at(-2)?.id).toBe(el.id);
    expect(moveLayer(d, 0, el.id, 1)).toEqual(d);
    expect(updateElement(d, 0, el.id, { x: 1 }).pages[0].elements.at(-1)?.x).toBe(1);
    expect(EXAMPLE_DESIGN.pages[0].elements).toHaveLength(5);
  });

  it("changes the PM290 length within the roll's limits", () => {
    expect(setLength(EXAMPLE_DESIGN, 0, 48).size.heightMm).toBe(48);
    expect(setLength(EXAMPLE_DESIGN, 0, 1).size.heightMm).toBe(5);
  });

  it("fits a design onto the other printer and says what suffers", () => {
    const { design, notes } = retarget(EXAMPLE_DESIGN, "hp6");
    expect(design.printer).toBe("hp6");
    expect(design.size).toEqual({ widthMm: 36, heightMm: 12 });
    for (const el of design.pages[0].elements) {
      expect(el.x).toBeGreaterThanOrEqual(0);
      expect(el.x + el.w).toBeLessThanOrEqual(36.01);
      expect(el.y + el.h).toBeLessThanOrEqual(12.01);
    }
    expect(notes).toContain("QR gets small and may not scan");
    const back = retarget(design, "pm290").design;
    expect(back.size.widthMm).toBe(48);
    expect(back.size.heightMm).toBe(16);
  });
});

describe("multi-select, drawing and layout", () => {
  const base = normalizeDesign({
    version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 30 },
    pages: [{ id: "p", elements: [
      { id: "a", type: "shape", shape: "rect", x: 5, y: 5, w: 10, h: 5 },
      { id: "b", type: "shape", shape: "rect", x: 20, y: 10, w: 6, h: 6 },
      { id: "c", type: "shape", shape: "rect", x: 40, y: 25, w: 4, h: 2 },
    ] }],
  });
  const els = (d: typeof base) => Object.fromEntries(d.pages[0].elements.map((e) => [e.id, e]));

  it("selects what a dragged box touches", () => {
    expect(elementsInRect(base.pages[0].elements, { x: 0, y: 0, w: 21, h: 11 })).toEqual(["a", "b"]);
  });

  it("moves and deletes several elements at once", () => {
    const moved = els(moveElements(base, 0, ["a", "b"], 1, -1));
    expect([moved.a.x, moved.a.y, moved.b.x, moved.b.y, moved.c.x]).toEqual([6, 4, 21, 9, 40]);
    expect(removeElements(base, 0, ["a", "c"]).pages[0].elements.map((e) => e.id)).toEqual(["b"]);
  });

  it("aligns one element to the margins and several to each other", () => {
    const label = { w: 48, h: 30 };
    expect(els(alignElements(base, 0, ["a"], "right", label, 2)).a.x).toBe(36);
    const together = els(alignElements(base, 0, ["a", "b"], "bottom", label));
    expect([together.a.y + together.a.h, together.b.y + together.b.h]).toEqual([16, 16]);
    expect(els(alignElements(base, 0, ["b"], "center", label)).b.x).toBe(21);
  });

  it("turns a freehand stroke into a path that stretches with its box", () => {
    const el = freehandElement([{ x: 10, y: 10 }, { x: 12, y: 11 }, { x: 14, y: 10 }, { x: 14.1, y: 10 }], 0.5)!;
    expect(el.type).toBe("path");
    expect([el.x, el.y, el.w, el.h]).toEqual([10, 10, 4, 1]);
    expect(el.type === "path" && [el.viewW, el.viewH, el.strokeMm]).toEqual([4, 1, 0.5]);
    expect(el.type === "path" && el.d.startsWith("M0 0")).toBe(true);
    const dot = freehandElement([{ x: 3, y: 3 }], 0.5)!;
    expect([dot.w, dot.h]).toEqual([0.5, 0.5]);
    expect(snapTo(3.26, 0.5)).toBe(3.5);
  });
});
