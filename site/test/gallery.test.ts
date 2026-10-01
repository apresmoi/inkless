// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { fireEvent, waitFor } from "@testing-library/dom";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { GLYPHCSS_CELL_ASPECT } from "../src/lib/raster.js";

// Run the page's actual client script against a small DOM, with transport and
// canvas boundaries injected. This covers the page wiring as well as the library.
const page = readFileSync("src/pages/gallery.astro", "utf8");
const clientScript = page.match(/<script>([\s\S]*?)<\/script>/)![1];
const script = ts.transpileModule(clientScript.replace(/^\s*import .*?;\s*$/gm, ""), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;

function mountGallery(print: () => Promise<boolean>, failConnect = false) {
  document.body.innerHTML = `
    <span id="gallery-badge">not connected</span>
    <aside id="unsupported-notice" hidden></aside>
    ${["FIRST", "SECOND"].map((art) => `<article class="gallery-card">
      <pre class="gallery-card__art">${art}</pre>
      <button class="gallery-card__load">load</button>
      <button class="gallery-card__print">print</button>
    </article>`).join("")}`;
  const renderAsciiArt = vi.fn(() => ({ width: 384, height: 101 }));
  const buildJob = vi.fn(() => ({}));
  const connect = vi.fn(async () => { if (failConnect) throw new Error("connection failed"); });
  const printer = {
    connected: false,
    connect: async () => { await connect(); printer.connected = true; },
    print: vi.fn(print),
  };
  const dependencies = {
    Printer: class { constructor() { return printer; } },
    isWebSerialSupported: () => true,
    renderAsciiArt, buildJob, PRINT_WIDTH: 384, GLYPHCSS_CELL_ASPECT,
    getGrayscale: () => new Float32Array(),
    ditherBits: () => new Uint8Array(),
    packRowsMsb: () => new Uint8Array(),
    invertBits: (bytes: Uint8Array) => bytes,
    queuePresetForApp: vi.fn(), withBase: (path: string) => path,
  };
  new Function(...Object.keys(dependencies), script)(...Object.values(dependencies));
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
  const prints = [...document.querySelectorAll<HTMLButtonElement>(".gallery-card__print")];
  return { renderAsciiArt, buildJob, connect, printer, buttons, prints };
}

afterEach(() => { document.body.innerHTML = ""; vi.restoreAllMocks(); });

it("uses the app's cell aspect and prevents two cards from starting overlapping jobs", async () => {
  let finish!: (ok: boolean) => void;
  const gate = new Promise<boolean>((resolve) => { finish = resolve; });
  const gallery = mountGallery(() => gate);
  fireEvent.click(gallery.prints[0]);
  await waitFor(() => expect(gallery.printer.print).toHaveBeenCalledTimes(1));
  expect(gallery.buttons.every((button) => button.disabled)).toBe(true);
  fireEvent.click(gallery.prints[1]);
  expect(gallery.connect).toHaveBeenCalledTimes(1);
  expect(gallery.printer.print).toHaveBeenCalledTimes(1);
  expect(gallery.renderAsciiArt).toHaveBeenCalledWith("FIRST", expect.any(HTMLCanvasElement), 384, GLYPHCSS_CELL_ASPECT);
  expect(gallery.buildJob).toHaveBeenCalledWith(expect.objectContaining({ heightDots: 101 }));

  finish(true);
  await waitFor(() => expect(gallery.buttons.every((button) => !button.disabled)).toBe(true));
  expect(document.querySelector("#gallery-badge")?.textContent).toBe("printed");
});

it("restores the controls after a failed connection without sending a job", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const gallery = mountGallery(async () => true, true);
  fireEvent.click(gallery.prints[0]);
  await waitFor(() => expect(document.querySelector("#gallery-badge")?.textContent).toBe("error"));
  expect(gallery.buttons.every((button) => !button.disabled)).toBe(true);
  expect(gallery.printer.print).not.toHaveBeenCalled();
});
