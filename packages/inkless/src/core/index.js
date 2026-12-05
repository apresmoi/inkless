// @ts-check
// Browser-safe core: rasters, printer protocols, the print session, the
// design document and its renderer, and 3D pen blueprints.
export * from "./bits.js";
export { printers, getPrinter, pm290, hp6 } from "./printers/index.js";
export { buildTsplJob, Pm290Replies } from "./printers/pm290.js";
export { buildHp6Job, rasterRows, fitWidth, frame as hp6Frame, Hp6Replies } from "./printers/hp6.js";
export { runSession, CHUNK_BYTES, PACE_MS, TIMEOUTS } from "./session.js";
export * from "./design/schema.js";
export { renderDesign, renderPage, designFromArtwork } from "./design/render.js";
export { applyFilter, FILTER_MODES } from "./design/filters.js";
export { qrModules, code128Bars } from "./design/codes.js";
export { parseStl, parseObj, makeBlueprint, demoModel, DEMO_MODELS } from "./blueprint/index.js";
