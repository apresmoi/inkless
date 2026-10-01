// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const testState = vi.hoisted(() => ({
  pendingPreset: null as string | null,
  ditherControl: null as null | ((method: "threshold" | "floyd-steinberg") => void),
  drawImageCalls: 0,
  ditherCalls: [] as Array<{ marker: number; method: string }>,
  published: [] as number[],
  asciiAspects: [] as number[],
  printerInstances: [] as Array<{ connected: boolean; status?: (message: string) => void }>,
  printGate: null as Promise<void> | null,
  imageGate: null as Promise<{ width: number; height: number }> | null,
  printedJobs: [] as Uint8Array[],
}));

vi.mock("../src/lib/raster.js", () => ({
  PRINT_WIDTH: 384,
  GLYPHCSS_CELL_ASPECT: 2,
  DEFAULT_LUMA_WEIGHTS: { r: 0.299, g: 0.587, b: 0.114 },
  loadImageBitmap: vi.fn(async () => testState.imageGate ?? { width: 20, height: 10 }),
  drawAdjustedToWidth: vi.fn((_bitmap, canvas: HTMLCanvasElement) => {
    testState.drawImageCalls += 1;
    canvas.dataset.sourceMarker = "11";
    return { width: 384, height: 192 };
  }),
  renderAsciiArt: vi.fn((art: string, canvas: HTMLCanvasElement, _width: number, aspect: number) => {
    testState.asciiAspects.push(aspect);
    canvas.dataset.sourceMarker = art === "LIVE_3D" ? "33" : art.startsWith("LIVE_SCENE") ? "44" : "22";
    return { width: 384, height: art === "LIVE_3D" ? 384 : 256 };
  }),
  getGrayscale: vi.fn((canvas: HTMLCanvasElement) => new Float32Array([Number(canvas.dataset.sourceMarker)])),
  adjustGray: vi.fn((gray: Float32Array) => gray),
  ditherBits: vi.fn((gray: Float32Array, _width: number, _height: number, method: string) => {
    testState.ditherCalls.push({ marker: gray[0], method });
    return new Uint8Array([gray[0]]);
  }),
  invertDitherBits: vi.fn((bits: Uint8Array) => bits),
  renderBitsPreview: vi.fn((bits: Uint8Array) => { testState.published.push(bits[0]); }),
  packRowsMsb: vi.fn(() => new Uint8Array()),
}));

vi.mock("../src/lib/tspl.js", () => ({ invertBits: vi.fn((bits) => bits), buildJob: vi.fn(() => new Uint8Array([7, 8, 9])) }));
vi.mock("../src/lib/printer.js", () => ({
  isWebSerialSupported: () => true,
  Printer: class {
    connected = false;
    busy = false;
    status?: (message: string) => void;
    constructor() { testState.printerInstances.push(this); }
    async connect(onStatus: (message: string) => void) { this.status = onStatus; this.connected = true; }
    async disconnect() { this.connected = false; }
    async print(job: Uint8Array) { testState.printedJobs.push(job); if (testState.printGate) await testState.printGate; return true; }
  },
}));
vi.mock("../src/lib/preset-transfer.js", () => ({
  takePendingPreset: () => {
    const preset = testState.pendingPreset;
    testState.pendingPreset = null;
    return preset;
  },
}));

vi.mock("../src/components/PrintApp/PrintShell", () => ({
  PrintShell: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PrintBody: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PrintRail: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PrintMain: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PrintTray: ({ children }: React.PropsWithChildren) => <div>{children}</div>,
  PrintMobileTabs: () => null,
}));
vi.mock("../src/components/Dock/Dock", () => ({ Dock: ({ header, children }: React.PropsWithChildren<{ header: React.ReactNode }>) => <div>{header}{children}</div> }));
vi.mock("../src/components/Dock/slots", () => ({ useDockGui: () => ({}) }));
vi.mock("../src/components/Dock/primitives", () => ({
  useFolder: () => ({}),
  useOption: (_folder: unknown, label: string, _options: unknown, _value: unknown, onChange: (value: "threshold" | "floyd-steinberg") => void) => {
    if (label === "Dither") testState.ditherControl = onChange as typeof testState.ditherControl;
    return null;
  },
  useSlider: () => null,
  useToggle: () => null,
}));
vi.mock("../src/components/PrintApp/ImageMode", () => ({
  DEFAULT_IMAGE_ADJUSTMENTS: { brightness: 0, contrast: 0, gamma: 1, tintR: 1, tintG: 1, tintB: 1, invert: false, rotate: 0, scalePercent: 100 },
  ImageRail: () => null,
}));
vi.mock("../src/components/PrintApp/ThreeDMode", async () => {
  const ReactModule = await import("react");
  return {
    ThreeDRail: () => null,
    ThreeDDockFolder: () => null,
    ThreeDStage: ({ containerRef }: { containerRef: (node: HTMLElement | null) => void }) => {
      const ref = ReactModule.useRef<HTMLDivElement | null>(null);
      ReactModule.useEffect(() => { containerRef(ref.current); return () => containerRef(null); }, [containerRef]);
      return <div ref={ref} data-art="LIVE_3D" />;
    },
  };
});
vi.mock("../src/components/PrintApp/WordArtMode", () => ({
  WordArtRail: () => null,
  WordArtStage: () => null,
  WordArtDockFolder: () => null,
  useWordArtFont: () => ({ font: null, catalog: [], status: "", pickFamily: vi.fn() }),
}));
vi.mock("../src/components/PrintApp/SceneMode", async () => {
  const ReactModule = await import("react");
  return {
    SceneRail: ({ scene, onAddPrimitive, onRemove }: { scene: { objects: Array<{ id: string; name: string }> }; onAddPrimitive: () => void; onRemove: (id: string) => void }) => (
      <div>
        <button type="button" onClick={onAddPrimitive}>Add test shape</button>
        {scene.objects.map((object) => <button key={object.id} type="button" onClick={() => onRemove(object.id)}>Delete {object.name}</button>)}
      </div>
    ),
    SceneDockFolder: () => null,
    SceneStage: ({ scene, containerRef, onRenderableChange }: { scene: { objects: unknown[] }; containerRef: (node: HTMLElement | null) => void; onRenderableChange: (ready: boolean) => void }) => {
      const ref = ReactModule.useRef<HTMLDivElement | null>(null);
      const ready = scene.objects.length > 0;
      ReactModule.useEffect(() => { containerRef(ref.current); return () => containerRef(null); }, [containerRef]);
      ReactModule.useEffect(() => onRenderableChange(ready), [onRenderableChange, ready]);
      return <div ref={ref} data-art={ready ? "LIVE_SCENE" : ""} />;
    },
  };
});
vi.mock("../src/components/PrintApp/PaperStage", () => ({
  PaperStage: ({ canvasRef, hasSource, sourceLabel, chooseFile }: { canvasRef: React.Ref<HTMLCanvasElement>; hasSource: boolean; sourceLabel?: string; chooseFile?: { onFile: (file: File) => void } }) => (
    <div data-testid="paper" data-has-source={String(hasSource)} data-source-label={sourceLabel ?? ""}>
      <canvas ref={canvasRef} />
      {chooseFile && <button type="button" onClick={() => chooseFile.onFile(new File(["pixels"], "photo.png", { type: "image/png" }))}>choose test image</button>}
    </div>
  ),
}));
vi.mock("../src/components/PrintApp/galleryTray", () => ({
  loadStickerTiles: () => [{ kind: "sticker", id: "footer", label: "Footer sticker", art: "FOOTER" }],
  useShapeTiles: () => [],
}));
vi.mock("../src/components/PrintApp/stageShared", async () => {
  const ReactModule = await import("react");
  return {
    useGlyphOutputSync: (container: HTMLElement | null, onArt: (art: string) => void) => {
      const onArtRef = ReactModule.useRef(onArt);
      onArtRef.current = onArt;
      ReactModule.useEffect(() => {
        if (!container) return;
        let last: string | undefined;
        let timer = 0;
        const publish = () => {
          timer = 0;
          const art = container.dataset.art ?? "";
          if (art === last) return;
          last = art;
          onArtRef.current(art);
        };
        const schedule = () => { if (!timer) timer = window.setTimeout(publish, 0); };
        schedule();
        const observer = new MutationObserver(schedule);
        observer.observe(container, { attributes: true });
        return () => { observer.disconnect(); if (timer) clearTimeout(timer); };
      }, [container, onArt]);
    },
  };
});

import PrintApp from "../src/components/PrintApp/PrintApp";

describe("PrintApp source ownership", () => {
  beforeEach(() => {
    testState.pendingPreset = null;
    testState.ditherControl = null;
    testState.drawImageCalls = 0;
    testState.ditherCalls = [];
    testState.published = [];
    testState.asciiAspects = [];
    testState.printerInstances = [];
    testState.printGate = null;
    testState.imageGate = null;
    testState.printedJobs = [];
  });
  afterEach(cleanup);

  it("loads a gallery handoff while the app starts in its default 3D mode", async () => {
    testState.pendingPreset = "GALLERY";
    render(<PrintApp />);

    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-source-label")).toBe("loaded from gallery"));
    expect(screen.getByRole("button", { name: "Image" }).classList.contains("is-active")).toBe(true);
    expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("true");
    expect(testState.published.at(-1)).toBe(22);
    expect(testState.asciiAspects.at(-1)).toBe(2);
  });

  it("loads a footer sticker from default 3D and restores it with current dither settings", async () => {
    render(<PrintApp />);
    fireEvent.click(screen.getByTitle('Load "Footer sticker" into the app'));

    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-source-label")).toBe("gallery: Footer sticker"));
    expect(screen.getByRole("button", { name: "Image" }).classList.contains("is-active")).toBe(true);
    expect(testState.published.at(-1)).toBe(22);
    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    await waitFor(() => expect(testState.published.at(-1)).toBe(33));
    act(() => testState.ditherControl?.("floyd-steinberg"));
    fireEvent.click(screen.getByRole("button", { name: "Image" }));

    await waitFor(() => expect(testState.published.at(-1)).toBe(22));
    expect(testState.ditherCalls.at(-1)).toEqual({ marker: 22, method: "floyd-steinberg" });
  });

  it("restores an uploaded image after visiting 3D mode", async () => {
    render(<PrintApp />);
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    fireEvent.click(screen.getByRole("button", { name: "choose test image" }));
    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-source-label")).toBe("photo.png"));
    expect(testState.published.at(-1)).toBe(11);

    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    await waitFor(() => expect(testState.published.at(-1)).toBe(33));
    fireEvent.click(screen.getByRole("button", { name: "Image" }));

    await waitFor(() => expect(testState.published.at(-1)).toBe(11));
    expect(screen.getByTestId("paper").getAttribute("data-source-label")).toBe("photo.png");
    expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("true");
  });

  it("re-dithers the active 3D frame without rerunning a previously loaded image", async () => {
    render(<PrintApp />);
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    fireEvent.click(screen.getByRole("button", { name: "choose test image" }));
    await waitFor(() => expect(testState.published.at(-1)).toBe(11));
    fireEvent.click(screen.getByRole("button", { name: "3D" }));
    await waitFor(() => expect(testState.published.at(-1)).toBe(33));
    const imageDrawsBeforeDither = testState.drawImageCalls;

    act(() => testState.ditherControl?.("floyd-steinberg"));

    expect(testState.drawImageCalls).toBe(imageDrawsBeforeDither);
    expect(testState.ditherCalls.at(-1)).toEqual({ marker: 33, method: "floyd-steinberg" });
    expect(testState.published.at(-1)).toBe(33);
  });

  it("keeps a gallery selection when an older image decode finishes later", async () => {
    let finishImage!: (bitmap: { width: number; height: number }) => void;
    testState.imageGate = new Promise((resolve) => { finishImage = resolve; });
    render(<PrintApp />);
    fireEvent.click(screen.getByRole("button", { name: "Image" }));
    fireEvent.click(screen.getByRole("button", { name: "choose test image" }));
    fireEvent.click(screen.getByTitle('Load "Footer sticker" into the app'));
    await waitFor(() => expect(testState.published.at(-1)).toBe(22));

    await act(async () => { finishImage({ width: 20, height: 10 }); await testState.imageGate; });

    expect(testState.published.at(-1)).toBe(22);
    expect(screen.getByTestId("paper").getAttribute("data-source-label")).toBe("gallery: Footer sticker");
    expect(testState.drawImageCalls).toBe(0);
  });

  it("disables both printer actions during a job and clears readiness on disconnect", async () => {
    let finishPrint!: () => void;
    testState.printGate = new Promise<void>((resolve) => { finishPrint = resolve; });
    testState.pendingPreset = "GALLERY";
    render(<PrintApp />);
    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("true"));

    fireEvent.click(screen.getByRole("button", { name: "connect" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "disconnect" }).hasAttribute("disabled")).toBe(false));
    const printButton = screen.getByRole("button", { name: "print" });
    fireEvent.click(printButton);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "disconnect" }).hasAttribute("disabled")).toBe(true);
      expect(printButton.hasAttribute("disabled")).toBe(true);
    });

    await act(async () => { finishPrint(); await testState.printGate; });
    await waitFor(() => expect(screen.getByRole("button", { name: "disconnect" }).hasAttribute("disabled")).toBe(false));
    act(() => {
      testState.printerInstances[0].connected = false;
      testState.printerInstances[0].status?.("disconnected");
    });

    expect(screen.getByRole("button", { name: "connect" }));
    expect(screen.getByRole("button", { name: "print" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("not connected").classList.contains("error")).toBe(true);
  });

  it("disconnects from the connected button and clears print readiness", async () => {
    testState.pendingPreset = "GALLERY";
    render(<PrintApp />);
    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("true"));
    fireEvent.click(screen.getByRole("button", { name: "connect" }));
    const disconnect = await screen.findByRole("button", { name: "disconnect" });
    fireEvent.click(disconnect);
    await waitFor(() => expect(screen.getByRole("button", { name: "connect" })).toBeTruthy());
    expect(screen.getByRole("button", { name: "print" }).hasAttribute("disabled")).toBe(true);
  });

  it("routes Scene through the live stage, clears the paper after deleting its last object, and prints raw job bytes", async () => {
    render(<PrintApp />);
    fireEvent.click(screen.getByRole("button", { name: "Scene" }));
    await waitFor(() => expect(testState.published.at(-1)).toBe(44));
    expect(screen.getByRole("button", { name: "Scene" }).classList.contains("is-active")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "connect" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "print" }).hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "print" }));
    await waitFor(() => expect(testState.printedJobs).toHaveLength(1));
    expect(testState.printedJobs[0]).toEqual(new Uint8Array([7, 8, 9]));

    fireEvent.click(screen.getByRole("button", { name: "Delete Cube" }));
    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("false"));
    expect(screen.getByRole("button", { name: "print" }).hasAttribute("disabled")).toBe(true);
  });

  it("invalidates a composed Scene immediately when one of several objects is removed", async () => {
    render(<PrintApp />);
    fireEvent.click(screen.getByRole("button", { name: "Scene" }));
    await waitFor(() => expect(testState.published.at(-1)).toBe(44));
    fireEvent.click(screen.getByRole("button", { name: "Add test shape" }));
    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("true"));

    fireEvent.click(screen.getAllByRole("button", { name: "Delete Cube" })[0]);
    expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("false");
    expect(screen.getByRole("button", { name: "print" }).hasAttribute("disabled")).toBe(true);
    await waitFor(() => expect(screen.getByTestId("paper").getAttribute("data-has-source")).toBe("true"));
  });
});
