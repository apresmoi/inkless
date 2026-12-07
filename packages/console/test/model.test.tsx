import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as THREE from "three";
import { buildGhostObject } from "../src/scene/shapeGeometry";
import { ModelStudio, STARTER_BUILD, type BuiltModel } from "../src/model/ModelStudio";
import {
  addShape,
  computeAncestorMatrix,
  countVisibleShapes,
  createGroup,
  createShape,
  duplicateShape,
  ensureIds,
  findById,
  findNearestSiblingGroup,
  flattenVisibleIds,
  groupShapes,
  isEffectivelyHidden,
  moveIntoGroup,
  moveOutOfGroup,
  moveShapeOrder,
  removeShapes,
  toggleHidden,
  ungroupShape,
  type GroupShape,
  type ModelBuildDoc,
} from "../src/state/modelTree";

HTMLCanvasElement.prototype.getContext = (() => null) as never;

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
});

describe("model tree operations", () => {
  it("groups, ungroups with baked transforms, and deduplicates nested selections", () => {
    const doc = ensureIds({
      shapes: [
        { id: "a", kind: "box", size: [20, 20, 20], at: [10, 0, 0] },
        { id: "b", kind: "sphere", d: 16, at: [0, 5, 0] },
        { id: "c", kind: "cylinder", d: 10, h: 20 },
      ],
    });

    const { doc: grouped, groupId } = groupShapes(doc, ["a", "b"], "Pair");
    expect(groupId).toBeTruthy();
    expect(grouped.shapes).toHaveLength(2);
    const g = grouped.shapes[0] as GroupShape;
    expect(g.kind).toBe("group");
    expect(g.name).toBe("Pair");
    expect(g.shapes.map((s) => s.id)).toEqual(["a", "b"]);

    // Grouping a group together with its own child must not duplicate the child.
    const { doc: deduped } = groupShapes(grouped, [groupId!, "a"], "Outer");
    const outer = deduped.shapes[0] as GroupShape;
    expect(outer.shapes).toHaveLength(1);
    expect(outer.shapes[0].id).toBe(groupId);

    // Move and rotate the group by 90 deg around Z, then ungroup: children keep world positions.
    const movedGroupDoc: ModelBuildDoc = {
      shapes: grouped.shapes.map((s) => (s.id === groupId ? { ...s, at: [100, 0, 0], turn: [0, 0, 90] } : s)),
    };
    const { doc: ungrouped, childIds } = ungroupShape(movedGroupDoc, groupId!);
    expect(childIds).toEqual(["a", "b"]);
    expect(ungrouped.shapes).toHaveLength(3);
    // "a" was at [10, 0, 0]; rotating +90 around Z puts it at [0, 10, 0], plus [100, 0, 0] => [100, 10, 0].
    expect(findById(ungrouped, "a")!.shape.at).toEqual([100, 10, 0]);
    expect(findById(ungrouped, "a")!.shape.turn).toEqual([0, 0, 90]);
    // "b" was at [0, 5, 0]; rotating +90 around Z puts it at [-5, 0, 0], plus [100, 0, 0] => [95, 0, 0].
    expect(findById(ungrouped, "b")!.shape.at).toEqual([95, 0, 0]);
  });

  it("handles hide, move order, duplicate, remove, moveIntoGroup, moveOutOfGroup, and collapse visibility", () => {
    const base = ensureIds(STARTER_BUILD);
    expect(countVisibleShapes(base)).toBe(2);

    // Hiding a leaf reduces visible count.
    const hidLeaf = toggleHidden(base, "s-hole");
    expect(countVisibleShapes(hidLeaf)).toBe(1);
    expect(isEffectivelyHidden(hidLeaf, "s-hole")).toBe(true);
    expect(isEffectivelyHidden(hidLeaf, "s-box")).toBe(false);

    // Hiding the parent group hides all descendants effectively.
    const hidGroup = toggleHidden(base, "g-body");
    expect(countVisibleShapes(hidGroup)).toBe(0);
    expect(isEffectivelyHidden(hidGroup, "s-box")).toBe(true);
    expect(countVisibleShapes(toggleHidden(hidGroup, "g-body"))).toBe(2);

    // Reorder children inside group.
    const reordered = moveShapeOrder(base, "s-hole", -1);
    expect((reordered.shapes[0] as GroupShape).shapes.map((s) => s.id)).toEqual(["s-hole", "s-box"]);

    // Duplicate assigns fresh IDs and shifts X.
    const { doc: duped, newId } = duplicateShape(base, "s-box", 12);
    expect(newId).toBeTruthy();
    expect(newId).not.toBe("s-box");
    expect(findById(duped, newId!)!.shape.at).toEqual([12, 0, 0]);

    // Move out of group and back into nearest sibling group.
    const movedOut = moveOutOfGroup(base, "s-hole");
    expect(movedOut.shapes).toHaveLength(2);
    expect(findById(movedOut, "s-hole")!.parentId).toBeNull();
    expect(findNearestSiblingGroup(movedOut, "s-hole")?.id).toBe("g-body");

    const movedBack = moveIntoGroup(movedOut, "s-hole", "g-body");
    expect(movedBack.shapes).toHaveLength(1);
    expect(findById(movedBack, "s-hole")!.parentId).toBe("g-body");

    // Collapsed groups hide children from visible flat ID list.
    expect(flattenVisibleIds(base, new Set())).toEqual(["g-body", "s-box", "s-hole"]);
    expect(flattenVisibleIds(base, new Set(["g-body"]))).toEqual(["g-body"]);

    // Remove and addShape.
    const added = addShape(base, createShape("sphere"), "g-body");
    expect((added.shapes[0] as GroupShape).shapes).toHaveLength(3);
    const removed = removeShapes(added, ["s-hole"]);
    expect(findById(removed, "s-hole")).toBeNull();
    expect(countVisibleShapes(removed)).toBe(2);
  });

  it("computes exact nested ancestor transform matrix for children inside moved and rotated groups", () => {
    const doc: ModelBuildDoc = {
      shapes: [
        {
          id: "outer",
          kind: "group",
          at: [10, 20, 0],
          turn: [0, 0, 90],
          shapes: [
            {
              id: "inner",
              kind: "group",
              at: [5, 0, 3],
              shapes: [{ id: "leaf", kind: "box", size: [4, 4, 4], at: [0, 2, 0] }],
            },
          ],
        },
      ],
    };
    const mat = computeAncestorMatrix(doc, "leaf");
    // Applying mat to leaf's local origin [0, 2, 0]:
    // In inner frame: [5, 2, 3].
    // Rotated +90 deg around Z in outer: [-2, 5, 3].
    // Translated by outer.at [10, 20, 0]: [8, 25, 3].
    const worldPt = new THREE.Vector3(0, 2, 0).applyMatrix4(mat);
    expect(worldPt.x).toBeCloseTo(8, 4);
    expect(worldPt.y).toBeCloseTo(25, 4);
    expect(worldPt.z).toBeCloseTo(3, 4);
  });

  it("builds recursive ghost objects for groups and skips hidden children", () => {
    const group: GroupShape = createGroup(
      [
        { id: "a", kind: "box", size: [20, 20, 20] },
        { id: "b", kind: "cylinder", d: 10, h: 30, op: "cut", hidden: true },
        { id: "c", kind: "sphere", d: 12, at: [15, 0, 0], mirror: ["x"] },
      ],
      "Test",
    );
    const obj = buildGhostObject(group);
    // Visible children: box (1) + sphere (1) + mirrored sphere (1) = 3 children under root group.
    expect(obj.children).toHaveLength(3);
    const box = new THREE.Box3().setFromObject(obj);
    expect(box.isEmpty()).toBe(false);
    expect(box.min.x).toBeLessThan(-10); // mirrored sphere reaches -21
    expect(box.max.x).toBeGreaterThan(10); // original sphere reaches +21
  });
});

describe("ModelStudio UI", () => {
  it("builds the grouped starter model, supports adding, Cut out, hide, grouping, undo/redo, and Send to Blueprint", async () => {
    const onSend = vi.fn<(built: BuiltModel) => void>();
    const onNotice = vi.fn();
    render(<ModelStudio onSendToBlueprint={onSend} onNotice={onNotice} />);

    const tree = screen.getByRole("tree", { name: "Layers" });
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(3); // Body group + Box + Cylinder

    // Wait for the live CSG build to finish and enable Send to Blueprint.
    const sendBtn = screen.getByRole("button", { name: "Send to Blueprint" }) as HTMLButtonElement;
    await waitFor(() => expect(sendBtn.disabled).toBe(false), { timeout: 8000 });
    expect(screen.getByText("60 x 40 x 30 mm")).toBeTruthy();
    expect(screen.getByText("2 shapes")).toBeTruthy();

    // Add a sphere and switch it to Cut out from the floating viewport toolbar.
    const undoBtn = screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement;
    const redoBtn = screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "+ Sphere" }));
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(4);
    expect(undoBtn.disabled).toBe(false);

    const opGroup = screen.getByRole("radiogroup", { name: "Shape does" });
    fireEvent.click(within(opGroup).getByRole("radio", { name: "Cut out" }));
    expect(within(opGroup).getByRole("radio", { name: "Cut out" }).getAttribute("aria-checked")).toBe("true");

    // Dragging the diameter slider several times coalesces into one undo step; Ctrl+Z works on range inputs.
    const diam = screen.getByRole("slider", { name: "Diameter" }) as HTMLInputElement;
    diam.focus();
    fireEvent.change(diam, { target: { value: "40" } });
    fireEvent.change(diam, { target: { value: "52" } });
    expect(diam.value).toBe("52");

    fireEvent.keyDown(diam, { key: "z", ctrlKey: true });
    expect((screen.getByRole("slider", { name: "Diameter" }) as HTMLInputElement).value).toBe("30");
    expect(redoBtn.disabled).toBe(false);

    fireEvent.keyDown(window, { key: "Z", ctrlKey: true, shiftKey: true });
    expect((screen.getByRole("slider", { name: "Diameter" }) as HTMLInputElement).value).toBe("52");

    // Toggle hide eye on the Sphere reduces visible shape count from 3 to 2.
    expect(screen.getByText("3 shapes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Hide Sphere/ }));
    expect(screen.getByText("2 shapes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Show Sphere/ }));
    expect(screen.getByText("3 shapes")).toBeTruthy();

    // Group selected with Ctrl+G, then ungroup with Ctrl+Shift+G.
    fireEvent.keyDown(window, { key: "g", ctrlKey: true });
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(5);
    fireEvent.keyDown(window, { key: "G", ctrlKey: true, shiftKey: true });
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(4);

    // 3D handle keyboard shortcuts (R, Esc, G) and ghost toggle.
    const handles = screen.getByRole("radiogroup", { name: "3D handles" });
    expect(within(handles).getByRole("radio", { name: "Move" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(window, { key: "r" });
    expect(within(handles).getByRole("radio", { name: "Turn" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(within(handles).getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");
    const ghostBtn = screen.getByRole("button", { name: "Show shape ghost" });
    expect(ghostBtn.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(ghostBtn);
    expect(ghostBtn.getAttribute("aria-pressed")).toBe("false");

    // Send to Blueprint passes the built mesh, real size, and document.
    await waitFor(() => expect(sendBtn.disabled).toBe(false), { timeout: 8000 });
    fireEvent.click(sendBtn);
    expect(onSend).toHaveBeenCalledTimes(1);
    const built = onSend.mock.calls[0][0];
    expect(built.name).toBe("Your model");
    expect(built.mesh.positions.length).toBeGreaterThan(0);
    expect(built.sizeMm).toHaveLength(3);
    expect(built.doc.shapes[0].kind).toBe("group");

    // Copy link writes /model/?k=... and notifies.
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain("/model/?k=");
    expect(onNotice).toHaveBeenCalledWith("Model link copied.", true);

    // No em dashes anywhere in UI text.
    expect(within(document.body).queryByText(/\u2014/)).toBeNull();
  });

  it("groups and ungroups multiple selected layers via toolbar buttons", () => {
    const flat: ModelBuildDoc = {
      shapes: [
        { id: "b1", kind: "box", size: [40, 40, 20] },
        { id: "c1", kind: "cylinder", d: 14, h: 30, op: "cut" },
      ],
    };
    render(<ModelStudio initialDoc={flat} onSendToBlueprint={vi.fn()} />);

    const tree = screen.getByRole("tree", { name: "Layers" });
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(2);

    // Ctrl+Click Box to select both Cylinder and Box, then click Group button.
    fireEvent.click(screen.getByText("Box 40 x 40 x 20"), { ctrlKey: true });
    const actions = screen.getByRole("toolbar", { name: "Layer actions" });
    fireEvent.click(within(actions).getByRole("button", { name: "Group" }));
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(3); // 1 group + 2 children

    // Rename the group in the inspector, then ungroup via button.
    const nameInput = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "Shell" } });
    expect(screen.getByText("Shell")).toBeTruthy();

    fireEvent.click(within(actions).getByRole("button", { name: "Ungroup" }));
    expect(within(tree).getAllByRole("treeitem")).toHaveLength(2);
  });

  it("toggles grid snap modes, sticker guide sizes for PM290 and HP6-C, fit chip, and opens Blueprint from the minimap", async () => {
    const onSend = vi.fn<(built: BuiltModel) => void>();
    const smallDoc: ModelBuildDoc = {
      shapes: [{ id: "cube", kind: "box", size: [30, 30, 20] }],
    };
    const { rerender } = render(<ModelStudio printer="pm290" initialDoc={smallDoc} onSendToBlueprint={onSend} />);

    // Grid snap radio buttons toggle cleanly (default 1 mm).
    const snapGroup = screen.getByRole("radiogroup", { name: "Grid snap" });
    expect(within(snapGroup).getByRole("radio", { name: "1 mm" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(snapGroup).getByRole("radio", { name: "5 mm" }));
    expect(within(snapGroup).getByRole("radio", { name: "5 mm" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(snapGroup).getByRole("radio", { name: "10 mm" }));
    expect(within(snapGroup).getByRole("radio", { name: "10 mm" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(snapGroup).getByRole("radio", { name: "Off" }));
    expect(within(snapGroup).getByRole("radio", { name: "Off" }).getAttribute("aria-checked")).toBe("true");

    // Sticker guide starts enabled on PM290 with 48 x 48 selected; 30x30x20 cube fits 48 x 48.
    const guideBtn = screen.getByRole("button", { name: "Sticker guide" });
    expect(guideBtn.getAttribute("aria-pressed")).toBe("true");
    const sizeSelect = screen.getByRole("combobox", { name: "Sticker size" }) as HTMLSelectElement;
    expect(sizeSelect.value).toBe("48x48");
    await waitFor(() => expect(screen.getByText("fits 48 x 48")).toBeTruthy(), { timeout: 8000 });

    // Switching to HP6-C shows 36 x 12 mm and marks the 30x30x20 cube as larger than 36 x 12.
    rerender(<ModelStudio printer="hp6" initialDoc={smallDoc} onSendToBlueprint={onSend} />);
    expect(screen.queryByRole("combobox", { name: "Sticker size" })).toBeNull();
    expect(screen.getByText("36 x 12 mm")).toBeTruthy();
    await waitFor(() => expect(screen.getByText("larger than 36 x 12")).toBeTruthy(), { timeout: 8000 });

    // Toggling Sticker guide off hides the fit chip.
    fireEvent.click(guideBtn);
    expect(guideBtn.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("larger than 36 x 12")).toBeNull();
    fireEvent.click(guideBtn);
    expect(guideBtn.getAttribute("aria-pressed")).toBe("true");

    // Live Blueprint minimap renders label count and clicking it calls onSendToBlueprint.
    const minimap = await screen.findByRole("button", { name: "Open in Blueprint" }, { timeout: 8000 });
    expect(minimap.textContent).toMatch(/\d+ labels?/);
    fireEvent.click(minimap);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0].name).toBe("Your model");
  });
});
