import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Design } from "inkless";
import { BlueprintTool } from "../src/blueprint/BlueprintTool";
import { buildShapeGeometry, meshOrigin } from "../src/blueprint/shapeGeometry";

// jsdom has no canvas: blank pages stand in for the renderer.
vi.mock("inkless", async (load) => {
  const real = await load<typeof import("inkless")>();
  return {
    ...real,
    renderDesign: async (design: Design) => {
      const d = real.normalizeDesign(design);
      return d.pages.map((p) => ({ ...real.pageDots(d, p), bits: new Uint8Array(real.pageDots(d, p).width * real.pageDots(d, p).height), ink: 0 }));
    },
  };
});
HTMLCanvasElement.prototype.getContext = (() => null) as never;
// jsdom files cannot give their bytes directly; read them the old way.
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise<ArrayBuffer>((done) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(this);
  });
};

afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/"); // settings live in the address
});

const tool = (printer: "pm290" | "hp6" = "pm290", extra: Partial<Parameters<typeof BlueprintTool>[0]> = {}) => {
  const onPrint = vi.fn();
  render(<BlueprintTool printer={printer} state={{ kind: "browser", printer: { id: printer, status: "disconnected" }, canPrint: true }} onPrint={onPrint} onSave={vi.fn()} onEdit={vi.fn()} {...extra} />);
  return onPrint;
};
const printButton = () => screen.findByRole("button", { name: /^Print (all \d+|\d+ label)$/ }, { timeout: 4000 });
/** Every label starts ticked, so Print prints them all. */
const printAll = async () => fireEvent.click(await printButton());
const labelsShown = async () => Number((await printButton()).textContent!.match(/\d+/)![0]);
/** The build steps, opened from their button. */
const steps = () => {
  if (!screen.queryByRole("dialog", { name: "How to build it" })) fireEvent.click(screen.getByRole("button", { name: "How to build it" }));
  return screen.getByRole("dialog", { name: "How to build it" }).textContent!;
};

describe("blueprint tool", () => {
  it("opens a custom model sent from the Model tab, cuts it into panels, and offers Edit in Model", async () => {
    const onOpenModel = vi.fn();
    const doc = { shapes: [{ kind: "box" as const, size: [60, 40, 30] as [number, number, number] }, { kind: "cylinder" as const, d: 16, h: 40, op: "cut" as const, at: [0, 0, -5] as [number, number, number] }] };
    const { buildModel, decodeBuild, loadBuilder } = await import("inkless/blueprint");
    const mesh = buildModel(await loadBuilder(), doc);
    tool("pm290", { incoming: { name: "my part", mesh, sizeMm: mesh.sizeMm, doc, rev: 1 }, onOpenModel });
    await printButton();
    expect(screen.getByRole("radio", { name: "Panels" }).getAttribute("aria-checked")).toBe("true");
    await waitFor(() => expect(steps()).toMatch(/Build the inner frame from A1/), { timeout: 8000 });
    expect(steps()).toMatch(/bend P\d to its curve/i);
    await waitFor(() => expect(decodeBuild(new URLSearchParams(location.search).get("k"))?.shapes).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Edit in Model" }));
    expect(onOpenModel).toHaveBeenCalledWith(doc);
  });

  it("hands off to the Model tab when Build in Model is clicked", async () => {
    const onOpenModel = vi.fn();
    tool("pm290", { onOpenModel });
    await printButton();
    fireEvent.click(screen.getByRole("button", { name: "Build in Model" }));
    expect(onOpenModel).toHaveBeenCalledWith(undefined);
  });

  it("builds preview ghost geometry for every shape kind and matches meshOrigin", () => {
    const shapes = [
      { kind: "box", size: [40, 20, 10] },
      { kind: "cylinder", d: 20, h: 30, top: 0 },
      { kind: "sphere", d: 24 },
      { kind: "extrude", profile: { shape: "star", points: 5, d: 30, inner: 0.5 }, h: 12, twist: 30, scale: 0.8 },
      { kind: "revolve", profile: { shape: "circle", d: 8 }, r: 16, angle: 180 },
    ] as const;
    for (const s of shapes) {
      const geo = buildShapeGeometry(s as never);
      geo.computeBoundingBox();
      expect(geo.getAttribute("position").count).toBeGreaterThan(0);
      expect(geo.boundingBox!.min.z).toBeCloseTo(0, 1);
      geo.dispose();
    }
    expect(meshOrigin(new Float32Array([-10, -20, 5, 30, 20, 25]))).toEqual([10, 0, 5]);
  });

  it("cuts the duck with every method and explains how to build it", async () => {
    tool();
    await printButton();
    expect(steps()).toMatch(/Stand A1 and A2 upright/);
    fireEvent.click(screen.getByRole("radio", { name: "Radial" }));
    await waitFor(() => expect(steps()).toMatch(/Slide F1 in toward the centre/), { timeout: 4000 });
    fireEvent.click(screen.getByRole("radio", { name: "Unfold" }));
    await waitFor(() => expect(steps()).toMatch(/weld edges? \d/), { timeout: 4000 });
    expect(screen.getByText(/nets$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Stacked" }));
    await waitFor(() => expect(steps()).toMatch(/Lay C1 flat/), { timeout: 4000 });
  });

  it("needs more labels for a bigger model on fixed labels", async () => {
    const onPrint = tool();
    fireEvent.click(screen.getByRole("radio", { name: "48 x 48" }));
    await waitFor(() => expect(screen.getByText(/48 x 48 mm each/)).toBeTruthy());
    const small = await labelsShown();
    fireEvent.change(screen.getByRole("slider", { name: "Largest side" }), { target: { value: "300" } });
    await waitFor(async () => expect(await labelsShown()).toBeGreaterThan(small), { timeout: 4000 });
    await printAll();
    const design = onPrint.mock.calls[0][0] as Design;
    expect(design.size).toEqual({ widthMm: 48, heightMm: 48 });
  });

  it("takes typed numbers next to the sliders, and keeps explanations behind an (i)", async () => {
    tool();
    await printButton();
    const across = screen.getByRole("spinbutton", { name: "Across number" });
    fireEvent.change(across, { target: { value: "5" } });
    expect((screen.getByRole("slider", { name: "Across" }) as HTMLInputElement).value).toBe("5");
    fireEvent.change(across, { target: { value: "50" } });
    fireEvent.blur(across);
    expect((screen.getByRole("slider", { name: "Across" }) as HTMLInputElement).value).toBe("8"); // clamped to the most
    expect(screen.queryByText(/slot together/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About cut into" }));
    expect(screen.getByText(/slot together/i)).toBeTruthy();
  });

  it("searches the glyphcss and polycss models and fetches only the one picked", async () => {
    const box = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\nf 1 2 3 4\nf 5 8 7 6\nf 1 5 6 2\nf 2 6 7 3\nf 3 7 8 4\nf 4 8 5 1\n";
    const fetched: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => { fetched.push(url); return new Response(box); }));
    try {
      tool();
      await printButton();
      const search = screen.getByRole("combobox", { name: "Search models" });
      fireEvent.focus(search);
      fireEvent.change(search, { target: { value: "chicken" } });
      const hit = await screen.findByRole("option", { name: /Chicken/ });
      expect(fetched).toEqual([]); // nothing fetched until a model is picked
      fireEvent.pointerDown(hit);
      await waitFor(() => expect(screen.getByText(/Chicken by/)).toBeTruthy());
      expect(fetched).toEqual(["https://glyphcss.com/gallery/obj/chicken.obj"]);
      expect(new URLSearchParams(location.search).get("m")).toBe("chicken");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps HP6-C prints on its own labels", async () => {
    const onPrint = tool("hp6");
    expect((screen.getByRole("radio", { name: "Roll" }) as HTMLButtonElement).disabled).toBe(true);
    await printAll();
    expect((onPrint.mock.calls[0][0] as Design).printer).toBe("hp6");
  });

  it("opens a model file", async () => {
    tool();
    await printButton();
    const obj = "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\nf 1 2 3 4\nf 5 8 7 6\nf 1 5 6 2\nf 2 6 7 3\nf 3 7 8 4\nf 4 8 5 1\n";
    const file = new File([obj], "box.obj");
    fireEvent.change(screen.getByLabelText("3D model file"), { target: { files: [file] } });
    await waitFor(() => expect(screen.getAllByText("box.obj").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText(/Finished model: 120 x 120 x 120 mm/)).toBeTruthy(), { timeout: 4000 });
    fireEvent.change(screen.getByLabelText("3D model file"), { target: { files: [new File(["x"], "notes.txt")] } });
    await waitFor(() => expect(screen.getByText(/Could not read notes.txt/)).toBeTruthy());
    expect(within(document.body).queryByText(/\u2014/)).toBeNull();
  });

  it("highlights the matching piece when hovering a sticker or build-step tag without clearing selection", async () => {
    tool();
    await printButton();
    const strips = await waitFor(() => {
      const found = Array.from(document.querySelectorAll<HTMLButtonElement>("button.strip.paper"));
      expect(found.length).toBeGreaterThan(1);
      return found;
    });
    const first = strips[0];
    const second = strips.find((s) => s.title.split(" ")[0] !== first.title.split(" ")[0])!;
    const firstId = first.title.split(" ")[0];
    const secondId = second.title.split(" ")[0];

    fireEvent.click(first);
    expect(first.className).toContain("sel");
    expect(screen.getByText(`${firstId} selected`)).toBeTruthy();

    fireEvent.mouseEnter(second);
    expect(second.className).toContain("hov");
    expect(screen.getByText(secondId)).toBeTruthy();

    fireEvent.mouseLeave(second);
    expect(second.className).not.toContain("hov");
    expect(screen.getByText(`${firstId} selected`)).toBeTruthy();
  });
});
