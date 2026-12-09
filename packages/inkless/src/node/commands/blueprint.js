// @ts-check
// 3D pen blueprint and shapes model commands.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEMO_MODELS, LABELS, MODEL_TYPES, buildModel, demoModel, encodeBuild, loadBuilder, loadModel, makeBlueprint, normalizeBuild } from "../../core/blueprint/index.js";
import { SITE_URL, printers } from "../../core/index.js";
import { readStdin } from "../artwork.js";
import { openBrowser, showDesign } from "../console/client.js";
import { renderPages } from "../design.js";
import { fail, intOption, save, savePreviews } from "./args.js";

export async function runBlueprint(input, values, log) {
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
  const label = values.label ?? (values.printer === "hp6" ? "hp6" : values.printer === "jd166" ? "a4" : "roll");
  if (!LABELS[label]) fail(`--label is ${Object.keys(LABELS).join(", ")}`);
  if (values.printer && values.printer !== LABELS[label].printer) fail(`--label ${label} is for the ${LABELS[label].printer} printer`);
  const sizeMm = intOption(values.size ?? values.height, values.size ? "size" : "height", 10, 2000) ?? (mesh.sizeMm ? Math.max(...mesh.sizeMm) : 120);
  const marginMm = values.margin === undefined ? undefined : Number(values.margin);
  if (marginMm !== undefined && !(marginMm >= 0 && marginMm <= 50)) fail("--margin needs mm from 0 to 50");
  const blueprint = makeBlueprint(mesh, { method, fill, sizeMm, sizeBy: values.height ? "height" : "largest", penMm: 1.2, label, marginMm });
  const out = await save(values.out ?? "blueprint.json", JSON.stringify(blueprint.design, null, 2));
  const [w, d, h] = blueprint.sizeMm.map(Math.round);
  log(`${w} x ${d} x ${h} mm: ${blueprint.parts.length} pieces on ${blueprint.design.pages.length} label${blueprint.design.pages.length === 1 ? "" : "s"} (${label}), saved to ${out}`);
  blueprint.assembly.forEach((s) => log(`${s.step}. ${s.text}${s.parts.length ? ` (${s.parts.join(", ")})` : ""}`));
  if (values.preview) {
    const pages = await renderPages(blueprint.design);
    await savePreviews(pages, join(values.preview, "label.png"), log);
  }
  if (values.console) await showDesign(blueprint.design, { noOpen: values["no-open"], port: values.port, log });
}

const countShapes = (shapes) => shapes.reduce((n, s) => n + (s.kind === "group" ? countShapes(s.shapes) : 1), 0);
const countGroups = (shapes) => shapes.reduce((n, s) => n + (s.kind === "group" ? 1 + countGroups(s.shapes) : 0), 0);

export async function runModel(input, values, log) {
  const source = input === "-" ? "stdin" : input;
  const raw = input === "-" ? (await readStdin()).toString("utf8") : await readFile(input, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    fail(`${source} is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.shapes)) fail(`${source} needs a "shapes" array`);
  if (values.printer && !printers[values.printer]) fail(`--printer is ${Object.keys(printers).join(", ")}`);
  const label = values.label ?? (values.printer === "hp6" ? "hp6" : values.printer === "jd166" ? "a4" : "roll");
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
