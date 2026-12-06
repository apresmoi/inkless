// @ts-check
import { parseArgs } from "node:util";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { printers, getPrinter } from "../core/printers/index.js";
import { formatPageList, parsePageList } from "../core/pages.js";
import { runSession } from "../core/session.js";
import { DEMO_MODELS, LABELS, MODEL_TYPES, buildModel, demoModel, encodeBuild, loadBuilder, loadModel, makeBlueprint, normalizeBuild } from "../core/blueprint/index.js";
import { previewPng, readStdin } from "./artwork.js";
import { designFor, printPages, readDesignFile, renderPages } from "./design.js";
import { openTransport, pairedDevices } from "./transports/index.js";
import { canPick, picker } from "./picker.js";
import { startConsoleServer } from "./console/server.js";
import { printerActions } from "./console/actions.js";
import { ask, call, findServer, openBrowser, requireServer, startBackground } from "./console/client.js";
import { manageSkill } from "./skill.js";
import { fillFormat, formatFromDesign, listFormats } from "../core/formats/index.js";
import { SITE_URL, shareLink } from "../core/formats/share.js";
import { findFormat, saveFormat, savedFormats } from "./formats.js";

const USAGE = `inkless: print stickers and labels on Bluetooth thermal printers

  inkless print <design.json|image|text|->    print it
  inkless preview <design.json|image|text|->  save the exact black-and-white result as PNG
  inkless check                               is the printer there? prints nothing
  inkless printers                            supported printers, and which are paired
  inkless blueprint <model>                   cut a 3D model (stl, obj, glb, gltf, vox, or shapes .json) into flat pieces for a 3D pen
  inkless model <shapes.json|->               validate a 3D shapes model and print a /model/ editor link
  inkless console [design.json|image|text]    open the console: design with an agent, approve, print
  inkless formats                             ready-made label formats to fill in (and the ones you saved)
  inkless skill install                       teach your coding agent to use inkless

A design file is JSON with "version": 1 (see the skill for the format). A design can have
several pages; print makes one label per page and preview writes preview-1.png, preview-2.png...

Options for print and preview:
  --printer pm290|hp6      which printer (default pm290; a design file names its own)
  --style floyd|atkinson|ordered|threshold
                           how a photo's grays become dots (default floyd)
  --level <0-255>          lightness cut-off (default 128)
  --size <W>x<H>           label size in mm on the PM290 roll, e.g. 48x30
  --width <dots>           PM290 print width, 1-384 (default 384)
  --invert                 swap black and white
  --dark | --light         burn harder or softer
  --feed <mm>              PM290: blank paper after each label (default 12)
  --out <file.png>         preview: base name to save to (default /tmp/inkless/preview.png; several pages add -1, -2...)
  --format <id>            start from a label format instead of a file (see inkless formats)
  --set key=value          fill a format field; repeat it for each field (\\n makes a new line)
  --export-job <file>      print: save the printer bytes instead of printing (one page)
  --pages 2,4-5            print: only these labels of a multi-label design (after a failed print)

Connection (print, check, console):
  --address <MAC>          pick the printer by Bluetooth address
  --name <text>            pick a paired printer by name
  --ble                    use Bluetooth Low Energy (macOS) instead of Classic SPP

Blueprint:
  --method slotted|stacked|radial|unfold|panels
                             interlocking cross sections, level layers, fins held by rings,
                             folded nets with numbered edges, or the model's faces as panels
                             on an inner frame (default slotted; panels for shapes)
  A shapes .json builds the model from shapes, added, cut out or kept in order (mm):
    {"shapes":[{"kind":"box","size":[60,40,30]},{"kind":"cylinder","d":16,"h":40,"op":"cut","at":[0,0,-5]}]}
    kinds: box, cylinder (top: 0 for a cone), sphere, extrude (a profile: rect, circle,
    polygon, star or points; from, twist, scale), revolve (profile, r, angle), group (shapes,
    name); every shape takes op add|cut|keep, at [x,y,z], turn [x,y,z] degrees, mirror
    ["x","y","z"] and hidden.
    It keeps its real size unless --size or --height is given.
  --fill outline|solid|ribs  how each piece is drawn for the pen (default outline)
  --size <mm>                real size of the finished object's largest side (default 120)
  --height <mm>              or its real height instead
  --label roll|48x48|48x30|hp6
                             labels to print on: the PM290 roll at any length, fixed PM290
                             labels, or HP6-C 36x12 mm (default roll, hp6 with --printer hp6)
  --demo duck|rocket|chair|dino|vase   use a built-in model instead of a file
  --out <design.json>        where to save the labels (default blueprint.json)
  --preview <dir>            also save a PNG of every label there
  --console                  open the result in the console

Model:
  inkless model <shapes.json|->   validate shapes, print size, label estimate and a /model/ link
  --site <url>               website base URL (overrides INKLESS_SITE and https://inkless.sh)
  --open                     open the model link in your browser
  --out <file.json>          save the normalized shapes JSON
  --printer pm290|hp6        printer for the panels label estimate
  --label roll|48x48|48x30|hp6
                             label size for the panels label estimate

Console:
  inkless console                   start the console in the foreground and open the browser
  inkless console show <design>     agent: push a design (starts a console in the background if needed)
  inkless console say "<text>"      agent: post a chat message
  inkless console wait              agent: block until the human approves; prints one JSON line
  inkless console get               agent: print the current design (--out <file> to save it)
  inkless console stop              stop the console
  inkless console link [design]     print a website link with the design in it (or --format ... --set ...)
  --port <n>               port (default 4380, or the next free one)
  --no-open                do not open the browser
  --until approved|any     wait: stop on approval (default) or on any change
  --timeout <seconds>      wait: give up after this long (default 600, exit code 2)
  --since <rev>            wait: only changes after this revision
  --as <name>              show, say: the agent's name in the chat

Formats:
  inkless formats [--printer hp6]                 list them: id, size, printers, fields
  inkless formats show <id> [--json]              its fields and examples (--json: the whole format)
  inkless formats save <design.json> --name "My label" [--description ...]
                                                  save a design as your own format in ~/.inkless/formats
  Fill one anywhere a design goes: inkless preview --format parts-bin --set name="M4 NUTS" --set bin=12
  Fields you leave out keep their example. INKLESS_SITE changes the site console link uses.

Skill:
  inkless skill install [--agent claude|codex|all]   copy the skill into the agent's skills folder
  inkless skill uninstall [--agent ...]              remove it

Pair the printer first and close its phone app; only one of them can hold it.
`;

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
  ble: { type: "boolean", default: false },
  method: { type: "string" },
  fill: { type: "string" },
  height: { type: "string" },
  label: { type: "string" },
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

const fail = (message) => {
  throw Object.assign(new Error(message), { usage: true });
};

function parse(argv) {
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

function intOption(value, name, min, max) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(`--${name} needs a whole number from ${min} to ${max}`);
  return n;
}

/** --set key=value pairs as an object; a typed \n is a new line, as in plain text. */
function setValues(pairs = []) {
  return Object.fromEntries(pairs.map((pair) => {
    const at = pair.indexOf("=");
    if (at < 1) fail(`--set looks like key=value, not ${pair}`);
    return [pair.slice(0, at), pair.slice(at + 1).replace(/\\n/g, "\n")];
  }));
}

/** A format filled from --format and --set, or null when the command names a file instead. */
async function formatDesign(input, values) {
  if (!values.format) {
    if (values.set) fail("--set fills a format; add --format <id>");
    if (!input) fail("give an image, a design, some text or --format <id>");
    return null;
  }
  if (input) fail("give either a file or --format, not both");
  return fillFormat(await findFormat(values.format), setValues(values.set), { printer: values.printer });
}

/** The design a command works on: a format, a design file, or plain artwork. */
const designOf = async (input, values) => (await formatDesign(input, values)) ?? designFor(input, { printer: values.printer });

/** The design to print or preview: a format, a design file as written, or plain artwork shaped by the options. */
async function designFromInput(input, values, printer) {
  const filled = await formatDesign(input, values);
  if (filled) return filled;
  const sizeMatch = values.size ? /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(values.size) : null;
  if (values.size && !sizeMatch) fail("--size looks like 48x30 (millimetres)");
  const widthDots = intOption(values.width, "width", 1, 384);
  if ((values.size || widthDots) && printer.media.kind === "label") {
    fail(`${printer.name} labels are a fixed ${printer.media.widthMm}x${printer.media.heightMm} mm; drop --size and --width`);
  }
  const sizeMm = sizeMatch ? { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) } : undefined;
  if (sizeMm && sizeMm.width > printer.media.widthMm) fail(`${printer.name} prints at most ${printer.media.widthMm} mm wide; --size does not fit`);
  const style = values.style ?? "floyd";
  if (!["floyd", "atkinson", "ordered", "threshold"].includes(style)) fail("--style is floyd, atkinson, ordered or threshold");
  const level = intOption(values.level, "level", 0, 255);
  const filter = {
    mode: style === "threshold" ? "threshold" : "dither",
    ...(style !== "threshold" && { style }),
    ...(level !== undefined && { level }),
    ...(values.invert && { invert: true }),
  };
  return designFor(input, { printer: printer.id, filter, invert: values.invert, sizeMm, widthMm: widthDots && widthDots / 8 });
}

async function save(path, bytes) {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return target;
}

const describe = (printer, p) => `${printer.name} ${p.width}x${p.height} dots (${(p.width / 8).toFixed(1)}x${(p.height / 8).toFixed(1)} mm), ${p.ink} black`;

/** Pages as PNGs: the base path for one page, base-1.png, base-2.png... for several. */
async function savePreviews(pages, base, log) {
  const ext = extname(base) || ".png";
  const stem = base.slice(0, base.length - (extname(base) ? ext.length : 0));
  for (const [i, page] of pages.entries()) {
    const path = await save(pages.length === 1 ? base : `${stem}-${i + 1}${ext}`, previewPng(page));
    log(`preview saved to ${path}`);
  }
}

const withPrinter = async (printer, values, log, job) => {
  const transport = await openTransport({ printer, address: values.address, name: values.name, ble: values.ble });
  try {
    log(`connected to ${transport.info.name || printer.name} ${transport.info.address ?? ""}`.trim());
    await runSession({ transport, printer, job, onStatus: (m) => process.env.INKLESS_VERBOSE && log(m) });
  } finally {
    await transport.close();
  }
};

/** Which paired Bluetooth devices are supported printers: [{ printer, name, address }]. */
export const supportedPrinters = (devices) => devices.flatMap((d) => {
  const printer = Object.values(printers).find((p) => d.name.toLowerCase().includes(p.bluetoothName.toLowerCase()));
  return printer ? [{ printer, name: d.name, address: d.address }] : [];
});

const pairedPrinters = async () => supportedPrinters(await pairedDevices().catch(() => []));

const configPath = () => join(homedir(), ".inkless", "config.json");

async function readConfig() {
  try { return JSON.parse(await readFile(configPath(), "utf8")); } catch { return {}; }
}

async function saveDefaultPrinter(p) {
  const config = await readConfig();
  config.defaultPrinter = { printer: p.printer.id, name: p.name, address: p.address };
  await save(configPath(), JSON.stringify(config, null, 2) + "\n");
}

const listLines = (paired) => paired.map((p, i) => `  ${i + 1}. ${p.name}  ${p.address}  (--printer ${p.printer.id} --address ${p.address})`).join("\n");

/**
 * The printer to talk to when the command did not name one: the only paired
 * printer, the default set with `inkless printers`, or a pick from a list.
 * Without a terminal (agents) it stops and lists them, so nothing prints on a guess.
 */
async function choosePrinter(values, log, { model } = {}) {
  const paired = (await pairedPrinters()).filter((p) => !model || p.printer.id === model);
  if (values.address) return paired.find((p) => p.address.toLowerCase() === values.address.toLowerCase()) ?? null;
  if (paired.length <= 1) return paired[0] ?? null;
  const preferred = (await readConfig()).defaultPrinter;
  const fallback = preferred && paired.find((p) => p.address.toLowerCase() === preferred.address?.toLowerCase());
  if (fallback) return fallback;
  if (!canPick()) fail(`several printers are paired; pick one with --printer and --address, or set a default with inkless printers:\n${listLines(paired)}`);
  const { result } = picker({
    title: "Which printer?",
    rows: paired.map((p) => ({ label: p.name, detail: p.address })),
    hint: "↑↓ move · enter print here · q cancel · inkless printers sets a default",
  });
  const picked = await result;
  if (!picked) fail("no printer picked; nothing sent");
  return paired[picked.index];
}

/** Open the system's Bluetooth settings to pair a printer. */
function openBluetoothSettings(log) {
  if (process.platform === "darwin") spawn("open", ["x-apple.systempreferences:com.apple.BluetoothSettings"], { stdio: "ignore", detached: true }).unref();
  else log("Pair it with bluetoothctl: power on, scan on, pair <MAC>, trust <MAC>");
}

async function listPrinters(log) {
  const paired = await pairedPrinters();
  const preferred = (await readConfig()).defaultPrinter;
  const isDefault = (p) => preferred && p.address.toLowerCase() === preferred.address?.toLowerCase();
  if (!canPick()) {
    for (const p of Object.values(printers)) {
      const size = p.media.kind === "roll" ? `${p.media.widthMm} mm roll` : `${p.media.widthMm}x${p.media.heightMm} mm labels`;
      log(`${p.id.padEnd(7)} ${p.name}${p.aliases.length ? ` (${p.aliases.join(", ")})` : ""}, ${size}`);
    }
    log(paired.length ? `\npaired:\n${paired.map((p) => `  ${p.name}  ${p.address}${isDefault(p) ? "  (default)" : ""}`).join("\n")}` : "\nno supported printer is paired");
    return;
  }
  // Live list: check each printer in turn while the list is open.
  for (;;) {
    const rows = [
      ...paired.map((p) => ({ label: p.name, detail: `${p.address}${isDefault(p) ? "  default" : ""}`, status: "checking…", tone: /** @type {const} */ ("wait") })),
      { label: "Pair a new printer…", detail: "opens Bluetooth settings" },
    ];
    const view = picker({ title: "Printers on this computer", rows, hint: "↑↓ move · enter set as default · c check again · q quit", keys: { c: "check" } });
    (async () => {
      for (const [i, p] of paired.entries()) {
        await withPrinter(p.printer, { address: p.address }, () => {})
          .then(() => view.update(i, { status: "ready", tone: "ok" }))
          .catch(() => view.update(i, { status: "off, asleep or busy", tone: "bad" }));
      }
    })();
    const picked = await view.result;
    if (!picked) return;
    if (picked.action === "check") continue;
    if (picked.index === paired.length) return openBluetoothSettings(log);
    await saveDefaultPrinter(paired[picked.index]);
    return log(`${paired[picked.index].name} is now the default printer`);
  }
}

async function printOrPreview(command, input, values, log) {
  const namesItsPrinter = values.format || input?.endsWith(".json");
  if (command === "print" && !values["export-job"] && !values.printer && !values.name && !values.ble && !namesItsPrinter) {
    const chosen = await choosePrinter(values, log);
    if (chosen) {
      values = { ...values, printer: chosen.printer.id, address: chosen.address };
      log(`using ${chosen.name} ${chosen.address}`);
    }
  }
  const design = await designFromInput(input, values, getPrinter(values.printer));
  const printer = getPrinter(design.printer);
  if (values.printer && values.printer !== design.printer && input?.endsWith(".json")) fail(`the design is for ${design.printer}; drop --printer or edit the design`);
  const pages = await renderPages(design);
  pages.forEach((p) => log(describe(printer, p)));
  if (command === "preview") return savePreviews(pages, values.out ?? "/tmp/inkless/preview.png", log);

  const density = printer.density(values);
  if (values.feed !== undefined) {
    const feedMm = Number(values.feed);
    if (!(feedMm >= 0 && feedMm <= 50)) fail("--feed takes 0 to 50 mm");
    design.feedMm = feedMm;
  }
  const only = values.pages ? parsePageList(values.pages, pages.length) : undefined;
  const empty = pages.findIndex((p, i) => p.ink < 80 && (!only || only.includes(i)));
  if (empty >= 0) fail(`${pages.length > 1 ? `label ${empty + 1}` : "the artwork"} is almost empty (${pages[empty].ink} black dots); nothing sent`);
  await save("/tmp/inkless/last.png", previewPng(pages[0]));
  if (values["export-job"]) {
    if (pages.length > 1) fail("--export-job saves one label; this design has several pages");
    const job = printer.buildJob({ ...pages[0], density: design.density ?? density, feedMm: design.feedMm });
    return log(`saved ${job.length} printer bytes to ${await save(values["export-job"], job)}; nothing sent`);
  }
  // A design names its printer; find that one among the paired printers (Classic SPP only).
  const address = values.address ?? (values.name || values.ble ? undefined : (await choosePrinter(values, log, { model: printer.id }))?.address);
  let count;
  try {
    count = await printPages(design, pages, {
      openTransport, address, name: values.name, ble: values.ble, density, log, only,
      onStatus: (m) => process.env.INKLESS_VERBOSE && log(m),
    });
  } catch (error) {
    // Say exactly how to print only what is left.
    if (error.remaining?.length && pages.length > 1) error.message += `; print them with --pages ${formatPageList(error.remaining)}`;
    throw error;
  }
  log(`printed ${count} ${count === 1 ? "label" : "labels"}; the ${printer.name} confirmed it finished`);
}

/** Push a design to the console, starting one in the background if none runs. */
async function showDesign(design, values, log) {
  let server = await findServer();
  const started = !server;
  server ??= await startBackground({ noOpen: values["no-open"], port: values.port, printer: design.printer, address: values.address, name: values.name });
  await ask(server.port, "PUT", "/api/design", { design, from: "agent", agentName: values.as });
  log(`${started ? "console started" : "console updated"}: http://127.0.0.1:${server.port}`);
}

async function runBlueprint(input, values, log) {
  if (!input && !values.demo) fail(`blueprint needs a model file (${MODEL_TYPES.join(", ")}, or shapes .json) or --demo ${DEMO_MODELS.join("|")}`);
  if (values.demo && !DEMO_MODELS.includes(values.demo)) fail(`--demo is ${DEMO_MODELS.join(", ")}`);
  const shapes = !values.demo && /\.json$/i.test(input);
  const mesh = values.demo ? demoModel(values.demo)
    : shapes ? buildModel(await loadBuilder(), JSON.parse(await readFile(input, "utf8")))
    : loadModel(input, new Uint8Array(await readFile(input)));
  const method = values.method ?? (shapes ? "panels" : "slotted");
  const fill = values.fill ?? "outline";
  if (!["slotted", "stacked", "radial", "unfold", "panels"].includes(method)) fail("--method is slotted, stacked, radial, unfold or panels");
  if (!["outline", "solid", "ribs"].includes(fill)) fail("--fill is outline, solid or ribs");
  if (values.size && values.height) fail("use --size or --height, not both");
  const label = values.label ?? (values.printer === "hp6" ? "hp6" : "roll");
  if (!LABELS[label]) fail(`--label is ${Object.keys(LABELS).join(", ")}`);
  if (values.printer && values.printer !== LABELS[label].printer) fail(`--label ${label} is for the ${LABELS[label].printer} printer`);
  const sizeMm = intOption(values.size ?? values.height, values.size ? "size" : "height", 10, 2000) ?? (mesh.sizeMm ? Math.max(...mesh.sizeMm) : 120);
  const blueprint = makeBlueprint(mesh, { method, fill, sizeMm, sizeBy: values.height ? "height" : "largest", penMm: 1.2, label });
  const out = await save(values.out ?? "blueprint.json", JSON.stringify(blueprint.design, null, 2));
  const [w, d, h] = blueprint.sizeMm.map(Math.round);
  log(`${w} x ${d} x ${h} mm: ${blueprint.parts.length} pieces on ${blueprint.design.pages.length} labels (${label}), saved to ${out}`);
  blueprint.assembly.forEach((s) => log(`${s.step}. ${s.text}${s.parts.length ? ` (${s.parts.join(", ")})` : ""}`));
  if (values.preview) {
    const pages = await renderPages(blueprint.design);
    await savePreviews(pages, join(values.preview, "label.png"), log);
  }
  if (values.console) await showDesign(blueprint.design, values, log);
}

const countShapes = (shapes) => shapes.reduce((n, s) => n + (s.kind === "group" ? countShapes(s.shapes) : 1), 0);
const countGroups = (shapes) => shapes.reduce((n, s) => n + (s.kind === "group" ? 1 + countGroups(s.shapes) : 0), 0);

async function runModel(input, values, log) {
  const source = input === "-" ? "stdin" : input;
  const raw = input === "-" ? (await readStdin()).toString("utf8") : await readFile(input, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`${source} is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.shapes)) fail(`${source} needs a "shapes" array`);
  if (values.printer && !["pm290", "hp6"].includes(values.printer)) fail("--printer is pm290 or hp6");
  const label = values.label ?? (values.printer === "hp6" ? "hp6" : "roll");
  if (!LABELS[label]) fail(`--label is ${Object.keys(LABELS).join(", ")}`);
  if (values.printer && values.printer !== LABELS[label].printer) fail(`--label ${label} is for the ${LABELS[label].printer} printer`);

  const doc = normalizeBuild(parsed);
  const mesh = buildModel(await loadBuilder(), doc);
  const sizeMm = Math.max(...mesh.sizeMm);
  let labelCount = null;
  try {
    labelCount = makeBlueprint(mesh, { method: "panels", fill: "outline", sizeMm, sizeBy: "largest", penMm: 1.2, label }).design.pages.length;
  } catch {
    labelCount = null;
  }

  const [w, d, h] = mesh.sizeMm.map(Math.round);
  const shapes = countShapes(doc.shapes);
  const groups = countGroups(doc.shapes);
  const groupText = groups ? ` (${groups} ${groups === 1 ? "group" : "groups"})` : "";
  const estimate = labelCount !== null ? `, ~${labelCount} ${labelCount === 1 ? "label" : "labels"} (${label})` : "";
  log(`${w} x ${d} x ${h} mm: ${shapes} ${shapes === 1 ? "shape" : "shapes"}${groupText}${estimate}`);

  if (values.out) log(`saved to ${await save(values.out, JSON.stringify(doc, null, 2) + "\n")}`);
  const site = (values.site || process.env.INKLESS_SITE || SITE_URL).replace(/\/$/, "");
  const url = `${site}/model/?k=${encodeBuild(doc)}`;
  log(url);
  if (values.open) openBrowser(url);
}

/** `inkless console` in the foreground: serve until stopped. */
async function runConsole(input, values, log) {
  const running = await findServer();
  if (running) {
    if (input) await showDesign(await designFor(input, { printer: values.printer }), values, log);
    log(`console already running: http://127.0.0.1:${running.port}`);
    if (!values["no-open"]) openBrowser(`http://127.0.0.1:${running.port}`);
    return;
  }
  const printerId = getPrinter(values.printer).id;
  const actions = printerActions({ address: values.address, name: values.name });
  const server = await startConsoleServer({ port: intOption(values.port, "port", 0, 65535), printerId, ...actions });
  if (input) {
    const design = await designFor(input, { printer: printerId });
    server.state.design = design;
    server.state.printer.id = design.printer;
  }
  log(`inkless console: ${server.url}  (Ctrl-C to stop)`);
  if (!values["no-open"]) openBrowser(server.url);
  await new Promise((done) => {
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, done);
  });
  await server.close();
}

async function consoleCommand(command, input, values, log) {
  if (command === "console show") return showDesign(await designOf(input, values), values, log);
  if (command === "console link") return log(await shareLink(await designOf(input, values), process.env.INKLESS_SITE || SITE_URL));
  const { port, state, pid } = await requireServer();
  if (command === "console say") {
    await ask(port, "POST", "/api/messages", { from: "agent", text: input, agentName: values.as });
    return log("sent");
  }
  if (command === "console get") {
    if (!state.design) fail("the console has no design yet");
    const text = JSON.stringify(state.design, null, 2);
    return values.out ? log(`saved to ${await save(values.out, text)}`) : log(text);
  }
  if (command === "console stop") {
    process.kill(pid, "SIGTERM");
    return log("console stopped");
  }
  // wait: answer at once if the human has already approved, else long poll for the next change
  const until = values.until ?? "approved";
  if (!["approved", "any"].includes(until)) fail("--until is approved or any");
  const seconds = intOption(values.timeout, "timeout", 1, 3600) ?? 600;
  const since = intOption(values.since, "since", 0, 1e9) ?? (until === "approved" && ["approved", "printing", "printed", "error"].includes(state.status) ? 0 : state.rev);
  const answer = await call(port, "GET", `/api/wait?since=${since}&until=${until}&timeout=${seconds}`, undefined, (seconds + 10) * 1000);
  if (answer.status === 204) return 2;
  const { event, rev, status, design, messages } = answer.body;
  log(JSON.stringify({ event, rev, status, design, messages }));
  return event === "error" ? 1 : 0;
}

async function formatsCommand(command, input, values, log) {
  if (command === "formats save") {
    const design = await readDesignFile(input);
    if (!design) fail(`${input} is not a design file`);
    const name = values.name ?? design.title;
    if (!name) fail("formats save needs --name");
    const format = await saveFormat(formatFromDesign(design, { name, description: values.description }));
    return log(`saved ${format.id} with fields ${format.fields.map((f) => f.key).join(", ") || "(none)"}\nfill it with: inkless preview --format ${format.id} --set key=value`);
  }
  if (command === "formats show") {
    const f = await findFormat(input);
    if (values.json) return log(JSON.stringify(f, null, 2));
    log(`${f.name} (${f.id}${f.saved ? ", saved" : ""}): ${f.size.widthMm}x${f.size.heightMm} mm, ${f.formFactor}, fits ${f.printers.join(", ")}`);
    if (f.description) log(f.description);
    log("\nfields:");
    for (const field of f.fields) log(`  ${field.key.padEnd(12)} ${field.label.padEnd(14)} e.g. ${JSON.stringify(field.example)}`);
    const sets = f.fields.map((field) => `--set ${field.key}="${field.example.replace(/\n/g, "\\n")}"`).join(" ");
    return log(`\ntry: inkless preview --format ${f.id} ${sets}`);
  }
  if (values.printer && !["pm290", "hp6"].includes(values.printer)) fail("--printer is pm290 or hp6");
  const formats = [...listFormats(), ...(await savedFormats())].filter((f) => !values.printer || f.printers.includes(values.printer));
  for (const f of formats) {
    log(`${f.id.padEnd(18)} ${f.name.padEnd(18)} ${`${f.size.widthMm}x${f.size.heightMm} mm`.padEnd(10)} ${f.formFactor.padEnd(7)} ${f.printers.join(",").padEnd(10)} ${f.saved ? "saved  " : ""}${f.fields.map((x) => x.key).join(" ")}`);
  }
  log("\ninkless formats show <id> for its fields; inkless preview --format <id> --set key=value to fill one");
}

/**
 * @param {string[]} argv
 * @returns {Promise<number | void>} an exit code when it is not 0
 */
export async function main(argv, { log = console.log } = {}) {
  const { command, input, values } = parse(argv);
  if (command === "help") return log(USAGE);
  if (command === "printers") return listPrinters(log);
  if (command === "check") {
    // Named: check that one. Otherwise check every paired supported printer.
    const targets = values.printer || values.address || values.name
      ? [{ printer: getPrinter(values.printer ?? (await choosePrinter(values, log))?.printer.id), address: values.address, name: values.name }]
      : await pairedPrinters();
    if (!targets.length) fail("no supported printer found; pair it in your Bluetooth settings and allow inkless Bluetooth access when macOS asks, or pass --printer and --address");
    let failed = 0;
    for (const t of targets) {
      try {
        await withPrinter(t.printer, { address: t.address, name: t.name }, log);
        log(`${t.printer.name} answered its ${t.printer.handshakeName}; nothing printed`);
      } catch (error) {
        failed++;
        log(`${t.name ?? t.printer.name} ${t.address ?? ""}: ${error.message}`.replace(/ +:/, ":"));
      }
    }
    if (failed) process.exitCode = 1;
    return;
  }
  if (command === "print" || command === "preview") return printOrPreview(command, input, values, log);
  if (command === "blueprint") return runBlueprint(input, values, log);
  if (command === "model") return runModel(input, values, log);
  if (command === "console") return runConsole(input, values, log);
  if (command.startsWith("formats")) return formatsCommand(command, input, values, log);
  if (command.startsWith("skill")) return manageSkill(/** @type {"install" | "uninstall"} */ (command.split(" ")[1]), { agent: values.agent, dest: values.dest, log });
  return consoleCommand(command, input, values, log);
}
