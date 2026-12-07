// @ts-check
// Label format commands: list, show and save.
import { formatFromDesign, listFormats, printers } from "../../core/index.js";
import { readDesignFile } from "../design.js";
import { findFormat, saveFormat, savedFormats } from "../formats.js";
import { fail } from "./args.js";

export async function runFormats(command, input, values, log) {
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
  if (values.printer && !printers[values.printer]) fail(`--printer is ${Object.keys(printers).join(", ")}`);
  const formats = [...listFormats(), ...(await savedFormats())].filter((f) => !values.printer || f.printers.includes(values.printer));
  for (const f of formats) {
    log(`${f.id.padEnd(18)} ${f.name.padEnd(18)} ${`${f.size.widthMm}x${f.size.heightMm} mm`.padEnd(10)} ${f.formFactor.padEnd(7)} ${f.printers.join(",").padEnd(10)} ${f.saved ? "saved  " : ""}${f.fields.map((x) => x.key).join(" ")}`);
  }
  log("\ninkless formats show <id> for its fields; inkless preview --format <id> --set key=value to fill one");
}
