// @ts-check
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { printers, getPrinter } from "../core/printers/index.js";
import { runSession } from "../core/session.js";
import { loadArtwork, rasterize, previewPng } from "./artwork.js";
import { openTransport, pairedDevices } from "./transports/index.js";

const USAGE = `inkless: print stickers and labels on Bluetooth thermal printers

  inkless print <image|text|->     print it
  inkless preview <image|text|->   save the exact black-and-white result as a PNG
  inkless check                    is the printer there? prints nothing
  inkless printers                 supported printers, and which are paired

Options for print and preview:
  --printer pm290|hp6      which printer (default pm290)
  --style floyd|atkinson|ordered|threshold
                           how grays become dots (photos default to floyd, text to threshold)
  --level <0-255>          lightness cut-off (default 128, text 160)
  --size <W>x<H>           label size in mm on the PM290 roll, e.g. 48x30
  --width <dots>           PM290 print width, 1-384 (default 384)
  --invert                 swap black and white
  --dark | --light         burn harder or softer
  --out <file.png>         preview: where to save (default /tmp/inkless/preview.png)
  --export-job <file>      print: save the printer bytes instead of printing

Connection (print and check):
  --address <MAC>          pick the printer by Bluetooth address
  --name <text>            pick a paired printer by name

Pair the printer first and close its phone app; only one of them can hold it.
`;

const OPTIONS = /** @type {const} */ ({
  printer: { type: "string", default: "pm290" },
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
  help: { type: "boolean", short: "h", default: false },
});

/** Options each command accepts, so a typo never silently does nothing. */
const ACCEPTS = {
  print: ["printer", "style", "level", "size", "width", "invert", "dark", "light", "export-job", "address", "name"],
  preview: ["printer", "style", "level", "size", "width", "invert", "out"],
  check: ["printer", "address", "name"],
  printers: [],
};

const fail = (message) => {
  throw Object.assign(new Error(message), { usage: true });
};

function parse(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const [command, ...rest] = positionals;
  if (values.help || !command || command === "help") return { command: "help" };
  if (!(command in ACCEPTS)) fail(`unknown command ${command}`);
  const given = argv.filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")[0]);
  const stray = given.find((name) => name !== "help" && !ACCEPTS[command].includes(name));
  if (stray) fail(`${command} does not take --${stray}`);
  const needsInput = command === "print" || command === "preview";
  if (needsInput && rest.length !== 1) fail(`${command} needs one image, text file, '-' or quoted text`);
  if (!needsInput && rest.length) fail(`${command} takes no arguments`);
  return { command, input: rest[0], values };
}

function intOption(value, name, min, max) {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) fail(`--${name} needs a whole number from ${min} to ${max}`);
  return n;
}

async function artworkFor(input, values, printer) {
  const sizeMatch = values.size ? /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(values.size) : null;
  if (values.size && !sizeMatch) fail("--size looks like 48x30 (millimetres)");
  const widthDots = intOption(values.width, "width", 1, 384);
  if ((values.size || widthDots) && printer.media.kind === "label") {
    fail(`${printer.name} labels are a fixed ${printer.media.widthMm}x${printer.media.heightMm} mm; drop --size and --width`);
  }
  const raster = rasterize(await loadArtwork(input), printer, {
    style: values.style,
    level: intOption(values.level, "level", 0, 255),
    invert: values.invert,
    widthDots,
    sizeMm: sizeMatch ? { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) } : undefined,
  });
  return raster;
}

async function save(path, bytes) {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return target;
}

const describe = (printer, r) => `${printer.name} ${r.width}x${r.height} dots (${(r.width / 8).toFixed(1)}x${(r.height / 8).toFixed(1)} mm), ${r.ink} black, ${r.style}`;

async function withPrinter(printer, values, job, log) {
  const transport = await openTransport({ printer, address: values.address, name: values.name });
  try {
    log(`connected to ${transport.info.name || printer.name} ${transport.info.address ?? ""}`.trim());
    return await runSession({ transport, printer, job, onStatus: (m) => process.env.INKLESS_VERBOSE && log(m) });
  } finally {
    await transport.close();
  }
}

/** @param {string[]} argv */
export async function main(argv, { log = console.log } = {}) {
  const { command, input, values } = parse(argv);
  if (command === "help") return log(USAGE);

  if (command === "printers") {
    for (const p of Object.values(printers)) {
      const size = p.media.kind === "roll" ? `${p.media.widthMm} mm roll` : `${p.media.widthMm}x${p.media.heightMm} mm labels`;
      log(`${p.id.padEnd(7)} ${p.name}${p.aliases.length ? ` (${p.aliases.join(", ")})` : ""}, ${size}`);
    }
    const devices = await pairedDevices().catch((e) => (log(`paired devices: ${e.message}`), []));
    const known = devices.filter((d) => Object.values(printers).some((p) => d.name.toLowerCase().includes(p.bluetoothName.toLowerCase())));
    log(known.length ? `\npaired:\n${known.map((d) => `  ${d.name}  ${d.address}`).join("\n")}` : "\nno supported printer is paired");
    return;
  }

  const printer = getPrinter(values.printer);

  if (command === "check") {
    await withPrinter(printer, values, undefined, log);
    return log(`${printer.name} answered its ${printer.handshakeName}; nothing printed`);
  }

  const raster = await artworkFor(input, values, printer);
  log(describe(printer, raster));

  if (command === "preview") {
    const path = await save(values.out ?? "/tmp/inkless/preview.png", previewPng(raster));
    return log(`preview saved to ${path}`);
  }

  if (raster.ink < 80) fail(`the artwork is almost empty (${raster.ink} black dots); nothing sent`);
  const job = printer.buildJob({ ...raster, density: printer.density(values) });
  await save("/tmp/inkless/last.png", previewPng(raster));
  if (values["export-job"]) {
    const path = await save(values["export-job"], job);
    return log(`saved ${job.length} printer bytes to ${path}; nothing sent`);
  }
  await withPrinter(printer, values, job, log);
  log(`printed; the ${printer.name} confirmed it finished`);
}
