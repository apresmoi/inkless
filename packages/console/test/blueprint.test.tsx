import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Design } from "inkless";
import { BlueprintTool } from "../src/blueprint/BlueprintTool";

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

const tool = (printer: "pm290" | "hp6" = "pm290") => {
  const onPrint = vi.fn();
  render(<BlueprintTool printer={printer} state={{ kind: "browser", printer: { id: printer, status: "disconnected" }, canPrint: true }} onPrint={onPrint} onSave={vi.fn()} onEdit={vi.fn()} />);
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
    expect(within(document.body).queryByText(/—/)).toBeNull();
  });
});
