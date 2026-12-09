// Types for the parts of the `inkless` core (plain JS with JSDoc) the console uses.
// The source of truth is packages/inkless/src/core/design/schema.js and blueprint/index.js.
declare module "inkless" {
  export function parsePageList(spec: string, count: number): number[];
  export function formatPageList(indexes: number[]): string;
  export type PrinterId = "pm290" | "hp6" | "jd166";
  export type AmazonItem = { asin?: string; query?: string; host?: string; label: string; detail?: string };
  export type PrinterCatalogEntry = {
    id: PrinterId;
    name: string;
    aliases: string[];
    also: string;
    blurb: string;
    shortMedia: string;
    paper: string;
    printArea: string;
    dots: string;
    imagePath: string;
    w: number;
    h: number;
    specs: [string, string][];
    amazon: { printer: AmazonItem; refills: AmazonItem[] };
  };
  export const AMAZON_TAG: string;
  export const AMAZON_DISCLOSURE: string;
  export const ADAPT_PRINTER_ISSUE_URL: string;
  export const ADAPT_PRINTER_PROMPT: string;
  export const PRINTER_ASINS: Partial<Record<PrinterId, string>>;
  export const PRINTER_CATALOG: PrinterCatalogEntry[];
  export function amazonProduct(asin: string, host?: string): string;
  export function amazonSearch(query: string, host?: string): string;
  export function amazonLink(entry: { asin?: string; query?: string; host?: string }): string;
  export function getPrinterCatalog(id: string): PrinterCatalogEntry;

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

  /** template: the {{key}} text a format filled this element's text or value from */
  type Base = { id: string; x: number; y: number; w: number; h: number; rotation?: number; invert?: boolean; template?: string };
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

  export type Page = { id: string; name?: string; heightMm?: number; parts?: { id: string; x: number; y: number; w: number; h: number }[]; elements: Element[] };
  export type Design = {
    version: 1;
    title?: string;
    printer: PrinterId;
    guides?: Guides;
    size: { widthMm: number; heightMm: number };
    pages: Page[];
    blueprint?: object;
    density?: number;
    /** PM290: blank paper after each label, mm (default 12) */
    feedMm?: number;
    format?: FilledFrom;
  };

  export type FormFactor = "square" | "wide" | "tall" | "round" | "tape" | "sheet";
  export type FormatField = { key: string; label: string; example: string };
  /** What a filled design remembers about its format. */
  export type FilledFrom = { id: string; name: string; fields: FormatField[]; values: Record<string, string> };
  export type Format = {
    id: string; name: string; description?: string; formFactor: FormFactor;
    size: { widthMm: number; heightMm: number }; printers: PrinterId[]; fields: FormatField[]; design: Design; saved?: boolean;
  };
  export const FORM_FACTORS: FormFactor[];
  export function listFormats(filter?: { printer?: PrinterId; formFactor?: FormFactor }): Format[];
  export function getFormat(id: string): Format | undefined;
  export function fillFormat(format: Format, values?: Record<string, string>, options?: { printer?: PrinterId }): Design;
  export function refillDesign(design: Design, values: Record<string, string>): Design;
  export function formatFromDesign(design: Design, meta: { name: string; id?: string; description?: string; formFactor?: FormFactor; fields?: FormatField[] }): Format;
  export function validateFormat(format: unknown): Format;
  export function clampLength(mm: number, printer?: PrinterId): number;
  export function retargetDesign(design: Design, printer: PrinterId): { design: Design; notes: string[] };
  export const SITE_URL: string;
  export function encodeShare(design: Design): Promise<string>;
  export function decodeShare(text: string): Promise<Design>;
  export function shareLink(design: Design, site?: string): Promise<string>;
  export function readShareHash(hash: string): { design?: string; json?: string; text?: string; format?: string; printer?: string };
  export function designFromJson(json: string): Design;
  export function askLinks(prompt: string): { chatgpt: string; claude: string };

  export type RenderedPage = { bits: Uint8Array; width: number; height: number; ink: number };
  export type CanvasKit = { createCanvas(width: number, height: number): any; loadImage(src: string): Promise<any>; Path2D?: any };

  export const DOTS_PER_MM: number;
  export const PT_TO_MM: number;
  export const PRINTER_SIZES: {
    pm290: { widthMm: number; minHeightMm: number; maxHeightMm: number; defaultHeightMm: number };
    hp6: { widthMm: number; heightMm: number };
    jd166: { widthMm: number; minHeightMm: number; maxHeightMm: number; defaultHeightMm: number };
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
    /** Pause the printer needs after one label before it takes the next. */
    settleMs?: number;
    density(options?: { dark?: boolean; light?: boolean }): number;
    buildJob(page: { bits: Uint8Array; width: number; height: number; density?: number; feedMm?: number }): Uint8Array;
  };
  export function getPrinter(id?: string): Printer;
  export type Transport = { write(bytes: Uint8Array): Promise<void>; onData(listener: (bytes: Uint8Array) => void): void; mtu?: number };
  export function runSession(options: {
    transport: Transport; printer: Printer; job?: Uint8Array; hello?: boolean;
    timeouts?: { handshakeMs?: number; completionMs?: number }; onStatus?: (message: string) => void;
  }): Promise<{ handshake: boolean; bytesWritten: number; completed: boolean }>;

  export type Mesh = { positions: Float32Array };
  export type BlueprintMethod = "slotted" | "stacked" | "radial" | "unfold" | "panels";
  export type LabelId = "roll" | "48x48" | "48x30" | "hp6" | "a4";
  export type BlueprintSettings = {
    method: BlueprintMethod;
    fill: "outline" | "solid" | "ribs";
    sizeMm?: number;
    sizeBy?: "largest" | "height";
    heightMm?: number;
    penMm: number;
    label?: LabelId;
    printer?: PrinterId;
    slicesX?: number;
    slicesY?: number;
    layers?: number;
    fins?: number;
    rings?: number;
    /** unfold: 0 or unset picks enough faces to fit the labels */
    faces?: number;
    ribSpacingMm?: number;
    /** clear paper around the pieces on each label; default 10 on A4, 1.5 on the rest */
    marginMm?: number;
    /** how labels of a split piece meet: butt the paper edges (default) or cut on a dashed line */
    join?: "edge" | "cut";
  };
  /** A flat piece's point [u, v] sits at origin + u * u + v * v (model mm, Z up). */
  export type Frame = { origin: number[]; u: number[]; v: number[] };
  export type Part = {
    id: string;
    name: string;
    polygons: number[][][];
    slots: { from: number[]; to: number[]; w: number }[];
    frame?: Frame;
    /** unfold: the net's faces on the simplified model, a triangle soup */
    surface?: Float32Array;
    faces?: number[][][];
    folds?: number[][][];
    valleys?: boolean[];
    notes?: { text: string; at: number[] }[];
  };
  /** mesh: the model scaled into the parts' frame (mm, centred on X and Y, standing on z = 0, Z up); sizeMm: width, depth, height */
  export type Blueprint = { parts: Part[]; design: Design; assembly: { step: number; text: string; parts: string[] }[]; mesh: Mesh; sizeMm: number[] };
  export const BLUEPRINT_LABELS: Record<LabelId, { printer: PrinterId; width: number; margin: number; height?: number; maxHeight?: number; edges?: number[] }>;
  export const MODEL_TYPES: readonly string[];
  export const DEMO_MODELS: readonly ["duck", "rocket", "chair", "dino", "vase"];
  export function parseStl(bytes: Uint8Array | ArrayBuffer | string): Mesh;
  export function parseObj(text: string): Mesh;
  export function loadModel(name: string, data: Uint8Array | ArrayBuffer | string): Mesh;
  export function makeBlueprint(mesh: Mesh, settings: BlueprintSettings): Blueprint;
  export function demoModel(name: (typeof DEMO_MODELS)[number]): Mesh;

  /** A small CAD: shapes added, cut or kept in list order (mm, degrees). */
  export type Vec2 = [number, number];
  export type Vec3 = [number, number, number];
  export type Profile =
    | { shape: "rect"; size: Vec2 }
    | { shape: "circle"; d: number }
    | { shape: "polygon"; sides: number; d: number }
    | { shape: "star"; points: number; d: number; inner: number }
    | { shape: "points"; points: Vec2[] };
  export type ShapeBody =
    | { kind: "box"; size: Vec3 }
    | { kind: "cylinder"; d: number; h: number; top?: number; sides?: number }
    | { kind: "sphere"; d: number }
    | { kind: "extrude"; profile: Profile; h: number; from?: "base" | "center"; twist?: number; scale?: number }
    | { kind: "revolve"; profile: Profile; r?: number; angle?: number }
    | { kind: "group"; shapes: Shape[] };
  export type Shape = ShapeBody & { id?: string; hidden?: boolean; op?: "add" | "cut" | "keep"; at?: Vec3; turn?: Vec3; mirror?: ("x" | "y" | "z")[]; name?: string };
  export type BuildDoc = { shapes: Shape[] };
  export type Builder = unknown;
  export const SHAPE_KINDS: readonly ShapeBody["kind"][];
  export function normalizeBuild(doc: unknown): BuildDoc;
  export function encodeBuild(doc: BuildDoc): string;
  export function decodeBuild(text: string | null | undefined): BuildDoc | null;
  export function loadBuilder(options?: { wasmUrl?: string }): Promise<Builder>;
  export function buildModel(builder: Builder, doc: BuildDoc): Mesh & { sizeMm: number[] };
}

declare module "inkless/blueprint" {
  export { BLUEPRINT_LABELS as LABELS, MODEL_TYPES, DEMO_MODELS, parseStl, parseObj, loadModel, makeBlueprint, demoModel, SHAPE_KINDS, normalizeBuild, encodeBuild, decodeBuild, loadBuilder, buildModel } from "inkless";
}
