// @ts-check
// Browser-safe core: rasters, printer protocols, the print session, the
// design document and its renderer. 3D pen blueprints load separately from
// "inkless/blueprint" so the 3D model loaders stay out of the main bundle.
export * from "./bits.js";
export {
  printers,
  getPrinter,
  pm290,
  hp6,
  AMAZON_TAG,
  AMAZON_DISCLOSURE,
  ADAPT_PRINTER_ISSUE_URL,
  ADAPT_PRINTER_PROMPT,
  PRINTER_ASINS,
  PRINTER_CATALOG,
  amazonProduct,
  amazonSearch,
  amazonLink,
  getPrinterCatalog,
} from "./printers/index.js";
export { buildTsplJob, Pm290Replies } from "./printers/pm290.js";
export { buildHp6Job, rasterRows, fitWidth, frame as hp6Frame, Hp6Replies } from "./printers/hp6.js";
export { runSession, CHUNK_BYTES, PACE_MS, TIMEOUTS } from "./session.js";
export * from "./design/schema.js";
export { parsePageList, formatPageList } from "./pages.js";
export { renderDesign, renderPage, designFromArtwork } from "./design/render.js";
export { applyFilter, FILTER_MODES } from "./design/filters.js";
export { qrModules, code128Bars } from "./design/codes.js";
export * from "./formats/index.js";
export { encodeShare, decodeShare, shareLink, readShareHash, designFromJson, askLinks, SITE_URL } from "./formats/share.js";
