// @ts-check
import { pm290 } from "./pm290.js";
import { hp6 } from "./hp6.js";

export const printers = { pm290, hp6 };

/** @param {string} id */
export function getPrinter(id = "pm290") {
  const printer = printers[id.toLowerCase()];
  if (!printer) throw new Error(`unknown printer ${id}; use ${Object.keys(printers).join(" or ")}`);
  return printer;
}

export { pm290, hp6 };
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
