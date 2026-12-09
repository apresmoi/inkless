// @ts-check
// Shared CLI argument parsing, validation, design loading and file output helpers.
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fillFormat } from "../../core/index.js";
import { previewPng } from "../artwork.js";
import { designFor } from "../design.js";
import { findFormat } from "../formats.js";

const OPTIONS = /** @type {const} */ ({
  printer: { type: "string" },
  style: { type: "string" },
  level: { type: "string" },
  size: { type: "string" },
  width: { type: "string" },
  invert: { type: "boolean", default: false },
  dark: { type: "boolean", default: false },
  light: { type: "boolean", default: false },
  out: { type: "string" },
  "export-job": { type: "string" },
  pages: { type: "string" },
  feed: { type: "string" },
  address: { type: "string" },
  name: { type: "string" },
  ble: { type: "boolean" },
  method: { type: "string" },
  fill: { type: "string" },
  height: { type: "string" },
  label: { type: "string" },
  margin: { type: "string" },
  demo: { type: "string" },
  preview: { type: "string" },
  console: { type: "boolean", default: false },
  port: { type: "string" },
  "no-open": { type: "boolean", default: false },
  open: { type: "boolean", default: false },
  site: { type: "string" },
  until: { type: "string" },
  timeout: { type: "string" },
  since: { type: "string" },
  as: { type: "string" },
  agent: { type: "string" },
  dest: { type: "string" },
  format: { type: "string" },
  set: { type: "string", multiple: true },
  description: { type: "string" },
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
});

const ART = ["printer", "style", "level", "size", "width", "invert"];
const CONNECT = ["address", "name", "ble"];
const FORMAT = ["format", "set"];

/** Per command: the options it accepts and how many words follow it, so a typo never silently does nothing. */
const COMMANDS = {
  print: { accepts: [...ART, "dark", "light", "feed", "export-job", "pages", ...CONNECT, ...FORMAT], args: [0, 1] },
  preview: { accepts: [...ART, "out", ...FORMAT], args: [0, 1] },
  check: { accepts: ["printer", ...CONNECT], args: [0, 0] },
  printers: { accepts: [], args: [0, 0] },
  blueprint: { accepts: ["method", "fill", "size", "height", "label", "demo", "out", "preview", "console", "printer", "port", "no-open"], args: [0, 1] },
  model: { accepts: ["site", "open", "out", "printer", "label"], args: [1, 1] },
  console: { accepts: ["port", "no-open", "printer", ...CONNECT], args: [0, 1] },
  "console show": { accepts: ["port", "no-open", "printer", "as", ...CONNECT, ...FORMAT], args: [0, 1] },
  "console say": { accepts: ["as"], args: [1, 1] },
  "console wait": { accepts: ["until", "timeout", "since"], args: [0, 0] },
  "console get": { accepts: ["out"], args: [0, 0] },
  "console stop": { accepts: [], args: [0, 0] },
  "console link": { accepts: ["printer", ...FORMAT], args: [0, 1] },
  formats: { accepts: ["printer"], args: [0, 0] },
  "formats show": { accepts: ["json"], args: [1, 1] },
  "formats save": { accepts: ["name", "description"], args: [1, 1] },
  "skill install": { accepts: ["agent", "dest"], args: [0, 0] },
  "skill uninstall": { accepts: ["agent", "dest"], args: [0, 0] },
};
const SUBCOMMANDS = { console: ["show", "say", "wait", "get", "stop", "link"], skill: ["install", "uninstall"], formats: ["show", "save"] };

export const fail = (message) => {
  throw Object.assign(new Error(message), { usage: true });
};

export function parse(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const [first, ...rest] = positionals;
  if (values.help || !first || first === "help") return { command: "help" };
  if (!(first in COMMANDS) && !(first in SUBCOMMANDS)) fail(`unknown command ${first}`);
  if (first === "skill" && !SUBCOMMANDS.skill.includes(rest[0])) fail("skill needs install or uninstall");
  const command = SUBCOMMANDS[first]?.includes(rest[0]) ? `${first} ${rest.shift()}` : first;
  const spec = COMMANDS[command];
  const given = argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")[0]);
  const stray = given.find((name) => name !== "help" && !spec.accepts.includes(name));
  if (stray) fail(`${command} does not take --${stray}`);
  const [min, max] = spec.args;
  if (rest.length < min || rest.length > max) {
    const what = command === "model" ? "shapes .json file or '-'" : /^(console|formats)/.test(command) ? "argument" : "image, design, text or '-'";
    fail(max === 0 ? `${command} takes no arguments` : `${command} needs ${min === max ? "one" : "at most one"} ${what}`);
  }
  return { command, input: rest[0], values };
}

export function intOption(value, name, min, max) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(`--${name} needs a whole number from ${min} to ${max}`);
  return n;
}

/** --set key=value pairs as an object; a typed \n is a new line, as in plain text. */
export function setValues(pairs = []) {
  return Object.fromEntries(pairs.map((pair) => {
    const at = pair.indexOf("=");
    if (at < 1) fail(`--set looks like key=value, not ${pair}`);
    return [pair.slice(0, at), pair.slice(at + 1).replace(/\\n/g, "\n")];
  }));
}

/** A format filled from --format and --set, or null when the command names a file instead. */
export async function formatDesign(input, values) {
  if (!values.format) {
    if (values.set) fail("--set fills a format; add --format <id>");
    if (!input) fail("give an image, a design, some text or --format <id>");
    return null;
  }
  if (input) fail("give either a file or --format, not both");
  return fillFormat(await findFormat(values.format), setValues(values.set), { printer: values.printer });
}

/** The design a command works on: a format, a design file, or plain artwork. */
export const designOf = async (input, values) => (await formatDesign(input, values)) ?? designFor(input, { printer: values.printer });

export async function save(path, bytes) {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return target;
}

/** Pages as PNGs: the base path for one page, base-1.png, base-2.png... for several. */
export async function savePreviews(pages, base, log) {
  const ext = extname(base) || ".png";
  const stem = base.slice(0, base.length - (extname(base) ? ext.length : 0));
  for (const [i, page] of pages.entries()) {
    const path = await save(pages.length === 1 ? base : `${stem}-${i + 1}${ext}`, previewPng(page));
    log(`preview saved to ${path}`);
  }
}
