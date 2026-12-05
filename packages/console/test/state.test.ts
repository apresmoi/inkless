import { describe, expect, it } from "vitest";
import { EXAMPLE_DESIGN, type Design } from "inkless";
import { historyReducer, startHistory } from "../src/state/history";
import { addElement, moveLayer, newElement, pageSize, retarget, setLength, updateElement } from "../src/state/design";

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
