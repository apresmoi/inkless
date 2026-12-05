// What "Copy for agent" puts on the clipboard: the design and how to use it.
import type { Design } from "inkless";

export function agentNote(design: Design) {
  const name = design.format ? `My ${design.format.name.toLowerCase()}` : design.title || "My label";
  return [
    "Here is a label I made in the inkless label designer. Save the JSON below as label.json, then:",
    "  npx inkless preview label.json                 see exactly what prints",
    "  npx inkless console show label.json            open it in the console to keep editing it together",
    `  npx inkless formats save label.json --name "${name}"   keep it as a format to fill again`,
    ...(design.format ? [`It was filled from the "${design.format.id}" format; its fields are in "format".`] : []),
    "",
    "```json",
    JSON.stringify(design, null, 2),
    "```",
  ].join("\n");
}
