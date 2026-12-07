// @ts-check
// Label formats: reusable layouts with {{key}} placeholders that agents and
// people fill in, adapt to a printer, tweak, and save as new formats.
import { normalizeDesign } from "../design/index.js";
import { retargetDesign } from "./fit.js";
import { BUILT_IN } from "./library.js";

/**
 * @typedef {import("../design/index.js").Design} Design
 * @typedef {import("../design/index.js").PrinterId} PrinterId
 * @typedef {{ key: string, label: string, example: string }} FormatField
 * @typedef {"square" | "wide" | "tall" | "round" | "tape" | "sheet"} FormFactor
 * @typedef {object} Format
 * @property {string} id           lowercase letters, digits and dashes
 * @property {string} name
 * @property {string} [description]
 * @property {FormFactor} formFactor
 * @property {{ widthMm: number, heightMm: number }} size
 * @property {PrinterId[]} printers  the printers it fits; the first is the one it was drawn for
 * @property {FormatField[]} fields
 * @property {Design} design        text, qr and barcode values may hold {{key}}
 * @property {boolean} [saved]      a format someone saved, not a built-in one
 *
 * A filled design remembers where it came from in `design.format`
 * ({ id, name, fields, values }) and each filled element keeps its original
 * `template`, so the fields can be changed again after the layout was edited.
 */

export const FORM_FACTORS = /** @type {FormFactor[]} */ (["square", "wide", "tall", "round", "tape", "sheet"]);
const PRINTERS = ["pm290", "hp6", "jd166"];
const PRINTER_LABEL = { pm290: "PM290", hp6: "HP6-C", jd166: "JD-166" };
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/gi;
const CONTENT = { text: "text", qr: "value", barcode: "value" };

/**
 * Fill {{key}} placeholders; unknown keys stay as they are. Wi-Fi QR payloads
 * escape \ ; , : and " in values, so a password like "a;b" still scans.
 */
export function fillText(template, values) {
  const wifi = template.startsWith("WIFI:");
  return template.replace(PLACEHOLDER, (match, key) => {
    if (!(key in values)) return match;
    const value = String(values[key]);
    return wifi ? value.replace(/[\\;,:"]/g, "\\$&") : value;
  });
}

const keysIn = (text) => [...String(text).matchAll(PLACEHOLDER)].map((m) => m[1]);
const elementsOf = (design) => design.pages.flatMap((page) => page.elements);

/** Every placeholder key a design uses, in order of first use. */
export const placeholders = (design) => [...new Set(elementsOf(design).flatMap((el) => (CONTENT[el.type] ? keysIn(el.template ?? el[CONTENT[el.type]]) : [])))];

/** Does a label of this size suit a printer without shrinking it into something unreadable? */
export function fitsPrinter(size, printer) {
  if (printer === "pm290" || printer === "jd166") return true;
  const aspect = size.widthMm / size.heightMm;
  return aspect >= 2.4 && aspect <= 3.75;
}

export const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);

/**
 * Check a format and fill in what can be worked out. Throws with a plain reason.
 * @returns {Format}
 */
export function validateFormat(input) {
  const f = input ?? {};
  const fail = (why) => { throw new Error(`format ${f.id ?? f.name ?? ""}: ${why}`.replace(/  +/, " ")); };
  if (typeof f.id !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.id)) fail("id must be lowercase letters, digits and dashes");
  if (typeof f.name !== "string" || !f.name.trim()) fail("needs a name");
  if (!FORM_FACTORS.includes(f.formFactor)) fail(`formFactor is one of ${FORM_FACTORS.join(", ")}`);
  let design;
  try {
    design = normalizeDesign(f.design);
  } catch (error) {
    fail(error.message);
  }
  const printers = Array.isArray(f.printers) && f.printers.length ? f.printers : [design.printer];
  if (printers.some((p) => !PRINTERS.includes(p))) fail(`printers are ${PRINTERS.join(", ")}`);
  if (printers[0] !== design.printer) fail(`its first printer must be the design's (${design.printer})`);
  const fields = Array.isArray(f.fields) ? f.fields : [];
  const keys = fields.map((field) => field?.key);
  if (keys.some((k) => typeof k !== "string" || !/^[a-z][a-z0-9_]*$/.test(k))) fail("field keys are lowercase letters, digits and _");
  if (new Set(keys).size !== keys.length) fail("two fields share a key");
  const used = placeholders(design);
  const missing = used.find((k) => !keys.includes(k));
  if (missing) fail(`{{${missing}}} has no field`);
  const unused = keys.find((k) => !used.includes(k));
  if (unused) fail(`field ${unused} is not used in the design`);
  return {
    id: f.id,
    name: f.name.trim(),
    ...(f.description && { description: String(f.description) }),
    formFactor: f.formFactor,
    size: { ...design.size },
    printers,
    fields: fields.map(({ key, label, example }) => ({ key, label: String(label || key), example: String(example ?? "") })),
    design,
    ...(f.saved && { saved: true }),
  };
}

const LIBRARY = BUILT_IN.map(validateFormat);

/** The built-in formats, optionally only those for one printer or form factor. */
export function listFormats({ printer, formFactor } = {}) {
  return LIBRARY.filter((f) => (!printer || f.printers.includes(printer)) && (!formFactor || f.formFactor === formFactor));
}

/** A built-in format by id, or undefined. */
export const getFormat = (id) => LIBRARY.find((f) => f.id === id);

/**
 * A ready-to-print design from a format. Missing values use each field's
 * example; unknown keys are an error so typos never pass silently.
 * @param {Format} format
 * @param {Record<string, string>} [values]
 * @param {{ printer?: PrinterId }} [options]  adapt it to this printer (one the format lists)
 * @returns {Design}
 */
export function fillFormat(format, values = {}, { printer } = {}) {
  const keys = format.fields.map((f) => f.key);
  const stray = Object.keys(values).find((k) => !keys.includes(k));
  if (stray) throw new Error(`${format.name} has no field "${stray}"; its fields are ${keys.join(", ")}`);
  if (printer && !format.printers.includes(printer)) {
    throw new Error(`${format.name} does not fit the ${PRINTER_LABEL[printer] ?? printer}; it fits ${format.printers.join(", ")}`);
  }
  const all = Object.fromEntries(format.fields.map((f) => [f.key, values[f.key] ?? f.example]));
  const design = structuredClone(format.design);
  for (const el of elementsOf(design)) {
    const prop = CONTENT[el.type];
    if (!prop || !keysIn(el[prop]).length) continue;
    el.template = el[prop];
    el[prop] = fillText(el.template, all);
  }
  const filled = normalizeDesign({
    ...design,
    title: design.title ?? format.name,
    format: { id: format.id, name: format.name, fields: format.fields, values: all },
  });
  return printer ? retargetDesign(filled, printer).design : filled;
}

/**
 * Change the field values of a filled design, keeping its layout. An element
 * whose content was edited by hand keeps that edit and stops following its field.
 * @param {Design & { format?: any }} design
 * @param {Record<string, string>} values
 */
export function refillDesign(design, values) {
  if (!design.format) return design;
  const before = design.format.values ?? {};
  const after = { ...before, ...values };
  const pages = design.pages.map((page) => ({
    ...page,
    elements: page.elements.map((el) => {
      const prop = CONTENT[el.type];
      if (!prop || el.template === undefined) return el;
      if (el[prop] !== fillText(el.template, before)) {
        const { template, ...edited } = el;
        return edited;
      }
      return { ...el, [prop]: fillText(el.template, after) };
    }),
  }));
  return { ...design, pages, format: { ...design.format, values: after } };
}

/**
 * Turn a design into a format to save. Filled elements go back to their
 * placeholders; a {{key}} typed into any text becomes a field too.
 * @param {Design & { format?: any }} design
 * @param {{ name: string, id?: string, description?: string, formFactor?: FormFactor, fields?: FormatField[] }} meta
 * @returns {Format}
 */
export function formatFromDesign(design, meta) {
  const doc = normalizeDesign(design);
  const { format: origin, ...rest } = /** @type {any} */ (doc);
  const pages = rest.pages.map((page) => ({
    ...page,
    elements: page.elements.map((el) => {
      const { template, ...plain } = el;
      return template === undefined ? plain : { ...plain, [CONTENT[el.type]]: template };
    }),
  }));
  const blank = { ...rest, title: meta.name, pages };
  const known = new Map([...(origin?.fields ?? []), ...(meta.fields ?? [])].map((f) => [f.key, f]));
  const values = origin?.values ?? {};
  const fields = placeholders(blank).map((key) => {
    const field = known.get(key);
    return { key, label: field?.label ?? key.replace(/_/g, " "), example: values[key] ?? field?.example ?? "" };
  });
  const { widthMm, heightMm } = doc.size;
  const aspect = widthMm / heightMm;
  const formFactor = meta.formFactor ?? (aspect > 2.4 ? "tape" : aspect > 1.15 ? "wide" : aspect < 0.87 ? (heightMm > 64 ? "sheet" : "tall") : "square");
  const printers = /** @type {PrinterId[]} */ ([doc.printer, ...PRINTERS.filter((p) => p !== doc.printer && fitsPrinter(doc.size, p))]);
  const id = slug(meta.id ?? meta.name) || "my-format";
  return validateFormat({
    id: getFormat(id) ? `my-${id}` : id,
    name: meta.name,
    description: meta.description,
    formFactor,
    printers,
    fields,
    design: blank,
    saved: true,
  });
}

export { retargetDesign, clampLength } from "./fit.js";
export { encodeShare, decodeShare, shareLink, readShareHash, designFromJson, askLinks, SITE_URL } from "./share.js";
