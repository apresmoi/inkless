// @ts-check
// Printing, previewing, checking and discovering Bluetooth printers.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { formatPageList, getPrinter, parsePageList, printers, runSession } from "../../core/index.js";
import { previewPng } from "../artwork.js";
import { designFor, printPages, renderPages } from "../design.js";
import { configPath } from "../paths.js";
import { canPick, picker } from "../picker.js";
import { openTransport, pairedDevices } from "../transports/index.js";
import { fail, formatDesign, intOption, save, savePreviews } from "./args.js";

/** The design to print or preview: a format, a design file as written, or plain artwork shaped by the options. */
async function designFromInput(input, values, printer) {
  const filled = await formatDesign(input, values);
  if (filled) return filled;
  const sizeMatch = values.size ? /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(values.size) : null;
  if (values.size && !sizeMatch) fail("--size looks like 48x30 (millimetres)");
  const widthDots = intOption(values.width, "width", 1, printer.media.widthDots);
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

const describe = (printer, p) => `${printer.name} ${p.width}x${p.height} dots (${(p.width / 8).toFixed(1)}x${(p.height / 8).toFixed(1)} mm), ${p.ink} black`;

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

export async function listPrinters(log) {
  const paired = await pairedPrinters();
  const preferred = (await readConfig()).defaultPrinter;
  const isDefault = (p) => preferred && p.address.toLowerCase() === preferred.address?.toLowerCase();
  if (!canPick()) {
    for (const p of Object.values(printers)) {
      const size = p.media.kind === "roll"
        ? `${p.media.widthMm} mm roll`
        : p.media.kind === "sheet"
          ? `${p.media.widthMm}x${p.media.heightMm} mm A4 sheet / roll`
          : `${p.media.widthMm}x${p.media.heightMm} mm labels`;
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

export async function runCheck(values, log) {
  // Named: check that one. Otherwise check every paired supported printer.
  const targets = values.printer || values.address || values.name
    ? [{ printer: getPrinter(values.printer ?? (await choosePrinter(values, log))?.printer.id), address: values.address, name: values.name }]
    : await pairedPrinters();
  if (!targets.length) fail("no supported printer found; pair it in your Bluetooth settings and allow inkless Bluetooth access when macOS asks, or pass --printer and --address");
  let failed = 0;
  for (const t of targets) {
    try {
      await withPrinter(t.printer, { address: t.address, name: t.name, ble: values.ble }, log);
      log(`${t.printer.name} answered its ${t.printer.handshakeName}; nothing printed`);
    } catch (error) {
      failed++;
      log(`${t.name ?? t.printer.name} ${t.address ?? ""}: ${error.message}`.replace(/ +:/, ":"));
    }
  }
  if (failed) process.exitCode = 1;
}

export async function printOrPreview(command, input, values, log) {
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
  const autoBle = values.ble ?? (process.platform === "darwin" && Boolean(printer.connect?.preferBleOnMac) && !values.address);
  const address = values.address ?? (values.name || autoBle ? undefined : (await choosePrinter(values, log, { model: printer.id }))?.address);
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
