// Types for the parts of the `inkless` core (plain JS with JSDoc) the console uses.
// The source of truth is packages/inkless/src/core/design/schema.js and blueprint/index.js.
declare module "inkless" {
  export type PrinterId = "pm290" | "hp6";

  export type ImageFilter = {
    mode: "dither" | "threshold" | "edges" | "outline" | "halftone";
    style?: "floyd" | "atkinson" | "ordered";
    level?: number;
    brightness?: number;
    contrast?: number;
    gamma?: number;
    invert?: boolean;
    lineMm?: number;
    cellMm?: number;
  };

  type Base = { id: string; x: number; y: number; w: number; h: number; rotation?: number; invert?: boolean };
  export type TextElement = Base & {
    type: "text"; text: string; font?: "sans" | "serif" | "mono" | "display";
    sizePt?: number; weight?: 400 | 700; align?: "left" | "center" | "right"; lineHeight?: number;
  };
  export type ImageElement = Base & { type: "image"; src: string; fit?: "contain" | "cover" | "stretch"; filter?: ImageFilter };
  export type ShapeElement = Base & { type: "shape"; shape: "rect" | "ellipse" | "line"; strokeMm?: number; fill?: boolean; radiusMm?: number };
  export type QrElement = Base & { type: "qr"; value: string };
  export type BarcodeElement = Base & { type: "barcode"; value: string };
  export type PathElement = Base & { type: "path"; d: string; strokeMm?: number; fill?: boolean; viewW?: number; viewH?: number };
  export type Guides = { gridMm?: number; showGrid?: boolean; snap?: boolean; marginMm?: number };
  export type Element = TextElement | ImageElement | ShapeElement | QrElement | BarcodeElement | PathElement;

  export type Page = { id: string; name?: string; heightMm?: number; elements: Element[] };
  export type Design = {
    version: 1;
    title?: string;
    printer: PrinterId;
    guides?: Guides;
    size: { widthMm: number; heightMm: number };
    pages: Page[];
    blueprint?: object;
    density?: number;
  };

  export type RenderedPage = { bits: Uint8Array; width: number; height: number; ink: number };
  export type CanvasKit = { createCanvas(width: number, height: number): any; loadImage(src: string): Promise<any>; Path2D?: any };

  export const DOTS_PER_MM: number;
  export const PT_TO_MM: number;
  export const PRINTER_SIZES: {
    pm290: { widthMm: number; minHeightMm: number; maxHeightMm: number; defaultHeightMm: number };
    hp6: { widthMm: number; heightMm: number };
  };
  export const EXAMPLE_DESIGN: Design;
  export function newId(prefix?: string): string;
  export function normalizeDesign(input: unknown): Design;
  export function emptyDesign(printer?: PrinterId): Design;
  export function pageDots(design: Design, page: Page): { width: number; height: number };

  export function renderDesign(design: Design, kit: CanvasKit): Promise<RenderedPage[]>;
  export function renderPage(design: Design, pageIndex: number, kit: CanvasKit): Promise<RenderedPage>;
  export function designFromArtwork(
    art: { kind: "image"; src: string } | { kind: "text"; text: string },
    options?: { printer?: PrinterId; heightMm?: number; filter?: ImageFilter; aspect?: number },
  ): Design;

  export type Printer = {
    id: PrinterId;
    name: string;
    density(options?: { dark?: boolean; light?: boolean }): number;
    buildJob(page: { bits: Uint8Array; width: number; height: number; density?: number }): Uint8Array;
  };
  export function getPrinter(id?: string): Printer;
  export type Transport = { write(bytes: Uint8Array): Promise<void>; onData(listener: (bytes: Uint8Array) => void): void; mtu?: number };
  export function runSession(options: {
    transport: Transport; printer: Printer; job?: Uint8Array;
    timeouts?: { handshakeMs?: number; completionMs?: number }; onStatus?: (message: string) => void;
  }): Promise<{ handshake: boolean; bytesWritten: number; completed: boolean }>;

  export type Mesh = { positions: Float32Array };
  export type BlueprintSettings = {
    method: "slotted" | "stacked";
    fill: "outline" | "solid" | "ribs";
    heightMm: number;
    penMm: number;
    slicesX?: number;
    slicesY?: number;
    layers?: number;
    ribSpacingMm?: number;
    printer?: PrinterId;
  };
  export type Part = {
    id: string;
    name: string;
    polygons: number[][][];
    slots: { x: number; y: number; w: number; h: number }[];
    plane: { axis: "x" | "y" | "z"; offsetMm: number };
  };
  /** mesh: the model scaled into the parts' frame (mm, centred on X and Y, standing on z = 0, Z up) */
  export type Blueprint = { parts: Part[]; design: Design; assembly: { step: number; text: string; parts: string[] }[]; mesh: Mesh };
  export function parseStl(bytes: Uint8Array | ArrayBuffer): Mesh;
  export function parseObj(text: string): Mesh;
  export function makeBlueprint(mesh: Mesh, settings: BlueprintSettings): Blueprint;
  export function demoModel(name: "rocket" | "chair" | "dino"): Mesh;
}
