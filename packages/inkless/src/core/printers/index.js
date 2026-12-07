// @ts-check
import { pm290 } from "./pm290.js";
import { hp6 } from "./hp6.js";
import { jd166 } from "./jd166.js";

export const printers = { pm290, hp6, jd166 };

/** @param {string} id */
export function getPrinter(id = "pm290") {
  const printer = printers[id.toLowerCase()];
  if (!printer) throw new Error(`unknown printer ${id}; use ${Object.keys(printers).join(", ")}`);
  return printer;
}

export { pm290, hp6, jd166 };
export { buildTsplJob, Pm290Replies } from "./pm290.js";
export { buildHp6Job, rasterRows, fitWidth, frame as hp6Frame, Hp6Replies } from "./hp6.js";
export { buildJd166Job, Jd166Replies, JD166_MEDIA } from "./jd166.js";
export {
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
} from "./catalog.js";
