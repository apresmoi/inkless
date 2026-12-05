// @ts-check
import { parseArgs } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { printers, getPrinter } from "../core/printers/index.js";
import { runSession } from "../core/session.js";
import { parseObj, parseStl, makeBlueprint, demoModel } from "../core/blueprint/index.js";
import { previewPng } from "./artwork.js";
import { designFor, printPages, renderPages } from "./design.js";
import { openTransport, pairedDevices } from "./transports/index.js";
import { startConsoleServer } from "./console/server.js";
import { printerActions } from "./console/actions.js";
import { ask, call, findServer, openBrowser, requireServer, startBackground } from "./console/client.js";
import { manageSkill } from "./skill.js";

const USAGE = `inkless: print stickers and labels on Bluetooth thermal printers

  inkless print <design.json|image|text|->    print it
  inkless preview <design.json|image|text|->  save the exact black-and-white result as PNG
  inkless check                               is the printer there? prints nothing
  inkless printers                            supported printers, and which are paired
  inkless blueprint <model.stl|obj>           cut a 3D model into flat pieces for a 3D pen
  inkless console [design.json|image|text]    open the console: design with an agent, approve, print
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
  --out <file.png>         preview: base name to save to (default /tmp/inkless/preview.png; several pages add -1, -2...)
  --export-job <file>      print: save the printer bytes instead of printing (one page)

Connection (print, check, console):
  --address <MAC>          pick the printer by Bluetooth address
  --name <text>            pick a paired printer by name

Blueprint:
  --method slotted|stacked   interlocking cross sections, or flat layers (default slotted)
  --fill outline|solid|ribs  how each piece is drawn for the pen (default outline)
  --height <mm>              real height of the finished object (default 120)
  --demo rocket|chair|dino   use a built-in model instead of a file
  --out <design.json>        where to save the labels (default blueprint.json)
  --preview <dir>            also save a PNG of every label there
  --console                  open the result in the console

Console:
  inkless console                   start the console in the foreground and open the browser
  inkless console show <design>     agent: push a design (starts a console in the background if needed)
  inkless console say "<text>"      agent: post a chat message
  inkless console wait              agent: block until the human approves; prints one JSON line
  inkless console get               agent: print the current design (--out <file> to save it)
  inkless console stop              stop the console
  --port <n>               port (default 4380, or the next free one)
  --no-open                do not open the browser
  --until approved|any     wait: stop on approval (default) or on any change
  --timeout <seconds>      wait: give up after this long (default 600, exit code 2)
  --since <rev>            wait: only changes after this revision
  --as <name>              show, say: the agent's name in the chat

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
  address: { type: "string" },
  name: { type: "string" },
  method: { type: "string" },
  fill: { type: "string" },
  height: { type: "string" },
  demo: { type: "string" },
  preview: { type: "string" },
  console: { type: "boolean", default: false },
  port: { type: "string" },
  "no-open": { type: "boolean", default: false },
  until: { type: "string" },
  timeout: { type: "string" },
  since: { type: "string" },
  as: { type: "string" },
  agent: { type: "string" },
  dest: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
});

const ART = ["printer", "style", "level", "size", "width", "invert"];
const CONNECT = ["address", "name"];

/** Per command: the options it accepts and how many words follow it, so a typo never silently does nothing. */
const COMMANDS = {
  print: { accepts: [...ART, "dark", "light", "export-job", ...CONNECT], args: [1, 1] },
  preview: { accepts: [...ART, "out"], args: [1, 1] },
  check: { accepts: ["printer", ...CONNECT], args: [0, 0] },
  printers: { accepts: [], args: [0, 0] },
  blueprint: { accepts: ["method", "fill", "height", "demo", "out", "preview", "console", "printer", "port", "no-open"], args: [0, 1] },
  console: { accepts: ["port", "no-open", "printer", ...CONNECT], args: [0, 1] },
  "console show": { accepts: ["port", "no-open", "printer", "as", ...CONNECT], args: [1, 1] },
  "console say": { accepts: ["as"], args: [1, 1] },
  "console wait": { accepts: ["until", "timeout", "since"], args: [0, 0] },
  "console get": { accepts: ["out"], args: [0, 0] },
  "console stop": { accepts: [], args: [0, 0] },
  "skill install": { accepts: ["agent", "dest"], args: [0, 0] },
  "skill uninstall": { accepts: ["agent", "dest"], args: [0, 0] },
};
const SUBCOMMANDS = { console: ["show", "say", "wait", "get", "stop"], skill: ["install", "uninstall"] };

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
    fail(max === 0 ? `${command} takes no arguments` : `${command} needs ${min === max ? "one" : "at most one"} ${command.startsWith("console") ? "argument" : "image, design, text or '-'"}`);
  }
  return { command, input: rest[0], values };
}

function intOption(value, name, min, max) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(`--${name} needs a whole number from ${min} to ${max}`);
  return n;
}

/** The design to print or preview: a design file as written, or plain artwork shaped by the options. */
async function designFromInput(input, values, printer) {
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
  const transport = await openTransport({ printer, address: values.address, name: values.name });
  try {
    log(`connected to ${transport.info.name || printer.name} ${transport.info.address ?? ""}`.trim());
    await runSession({ transport, printer, job, onStatus: (m) => process.env.INKLESS_VERBOSE && log(m) });
  } finally {
    await transport.close();
  }
};

async function listPrinters(log) {
  for (const p of Object.values(printers)) {
    const size = p.media.kind === "roll" ? `${p.media.widthMm} mm roll` : `${p.media.widthMm}x${p.media.heightMm} mm labels`;
    log(`${p.id.padEnd(7)} ${p.name}${p.aliases.length ? ` (${p.aliases.join(", ")})` : ""}, ${size}`);
  }
  const devices = await pairedDevices().catch((e) => (log(`paired devices: ${e.message}`), []));
  const known = devices.filter((d) => Object.values(printers).some((p) => d.name.toLowerCase().includes(p.bluetoothName.toLowerCase())));
  log(known.length ? `\npaired:\n${known.map((d) => `  ${d.name}  ${d.address}`).join("\n")}` : "\nno supported printer is paired");
}

async function printOrPreview(command, input, values, log) {
  const design = await designFromInput(input, values, getPrinter(values.printer));
  const printer = getPrinter(design.printer);
  if (values.printer && values.printer !== design.printer && input.endsWith(".json")) fail(`the design is for ${design.printer}; drop --printer or edit the design`);
  const pages = await renderPages(design);
  pages.forEach((p) => log(describe(printer, p)));
  if (command === "preview") return savePreviews(pages, values.out ?? "/tmp/inkless/preview.png", log);

  const density = printer.density(values);
  const empty = pages.findIndex((p) => p.ink < 80);
  if (empty >= 0) fail(`${pages.length > 1 ? `label ${empty + 1}` : "the artwork"} is almost empty (${pages[empty].ink} black dots); nothing sent`);
  await save("/tmp/inkless/last.png", previewPng(pages[0]));
  if (values["export-job"]) {
    if (pages.length > 1) fail("--export-job saves one label; this design has several pages");
    const job = printer.buildJob({ ...pages[0], density: design.density ?? density });
    return log(`saved ${job.length} printer bytes to ${await save(values["export-job"], job)}; nothing sent`);
  }
  const count = await printPages(design, pages, {
    openTransport, address: values.address, name: values.name, density, log,
    onStatus: (m) => process.env.INKLESS_VERBOSE && log(m),
  });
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
  if (!input && !values.demo) fail("blueprint needs a model file (.stl or .obj) or --demo rocket|chair|dino");
  const mesh = values.demo
    ? demoModel(values.demo)
    : extname(input).toLowerCase() === ".obj" ? parseObj(await readFile(input, "utf8")) : parseStl(new Uint8Array(await readFile(input)));
  const method = values.method ?? "slotted";
  const fill = values.fill ?? "outline";
  if (!["slotted", "stacked"].includes(method)) fail("--method is slotted or stacked");
  if (!["outline", "solid", "ribs"].includes(fill)) fail("--fill is outline, solid or ribs");
  const blueprint = makeBlueprint(mesh, { method, fill, heightMm: intOption(values.height, "height", 10, 2000) ?? 120, penMm: 1.2, printer: values.printer ?? "pm290" });
  const out = await save(values.out ?? "blueprint.json", JSON.stringify(blueprint.design, null, 2));
  log(`${blueprint.parts.length} pieces on ${blueprint.design.pages.length} labels, saved to ${out}`);
  blueprint.assembly.forEach((s) => log(`${s.step}. ${s.text}${s.parts.length ? ` (${s.parts.join(", ")})` : ""}`));
  if (values.preview) {
    const pages = await renderPages(blueprint.design);
    await savePreviews(pages, join(values.preview, "label.png"), log);
  }
  if (values.console) await showDesign(blueprint.design, values, log);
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
  if (command === "console show") return showDesign(await designFor(input, { printer: values.printer }), values, log);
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

/**
 * @param {string[]} argv
 * @returns {Promise<number | void>} an exit code when it is not 0
 */
export async function main(argv, { log = console.log } = {}) {
  const { command, input, values } = parse(argv);
  if (command === "help") return log(USAGE);
  if (command === "printers") return listPrinters(log);
  if (command === "check") {
    const printer = getPrinter(values.printer);
    await withPrinter(printer, values, log);
    return log(`${printer.name} answered its ${printer.handshakeName}; nothing printed`);
  }
  if (command === "print" || command === "preview") return printOrPreview(command, input, values, log);
  if (command === "blueprint") return runBlueprint(input, values, log);
  if (command === "console") return runConsole(input, values, log);
  if (command.startsWith("skill")) return manageSkill(/** @type {"install" | "uninstall"} */ (command.split(" ")[1]), { agent: values.agent, dest: values.dest, log });
  return consoleCommand(command, input, values, log);
}
