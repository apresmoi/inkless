// @ts-check
import { parse } from "./commands/args.js";
import { listPrinters, printOrPreview, runCheck, supportedPrinters } from "./commands/print.js";
import { runBlueprint, runModel } from "./commands/blueprint.js";
import { runConsole, runConsoleSubcommand } from "./commands/console.js";
import { runFormats } from "./commands/formats.js";
import { runSkill } from "./commands/skill.js";

export { supportedPrinters };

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
  --printer pm290|hp6|jd166
                           which printer (default pm290; a design file names its own)
  --style floyd|atkinson|ordered|threshold
                           how a photo's grays become dots (default floyd)
  --level <0-255>          lightness cut-off (default 128)
  --size <W>x<H>           label or page size in mm, e.g. 48x30 (PM290) or 208x297 (JD-166)
  --width <dots>           print width in dots (1-384 PM290, 1-1664 JD-166)
  --invert                 swap black and white
  --dark | --light         burn harder or softer
  --feed <mm>              blank paper after each print (default 12 PM290, 0 JD-166)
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
  --label roll|48x48|48x30|hp6|a4
                             paper to print on: PM290 roll or fixed labels, HP6-C 36x12 mm,
                             or JD-166 A4 208x297 mm (default matches --printer)
  --margin <mm>              clear paper around the pieces (default 10 on A4, 1.5 on labels)
  --demo duck|rocket|chair|dino|vase   use a built-in model instead of a file
  --out <design.json>        where to save the labels (default blueprint.json)
  --preview <dir>            also save a PNG of every label there
  --console                  open the result in the console

Model:
  inkless model <shapes.json|->   validate shapes, print size, label estimate and a /model/ link
  --site <url>               website base URL (overrides INKLESS_SITE and https://inkless.sh)
  --open                     open the model link in your browser
  --out <file.json>          save the normalized shapes JSON
  --printer pm290|hp6|jd166  printer for the panels label estimate
  --label roll|48x48|48x30|hp6|a4
                             paper size for the panels label estimate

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

/**
 * @param {string[]} argv
 * @returns {Promise<number | void>} an exit code when it is not 0
 */
export async function main(argv, { log = console.log } = {}) {
  const { command, input, values } = parse(argv);
  if (command === "help") return log(USAGE);
  if (command === "printers") return listPrinters(log);
  if (command === "check") return runCheck(values, log);
  if (command === "print" || command === "preview") return printOrPreview(command, input, values, log);
  if (command === "blueprint") return runBlueprint(input, values, log);
  if (command === "model") return runModel(input, values, log);
  if (command === "console") return runConsole(input, values, log);
  if (command.startsWith("formats")) return runFormats(command, input, values, log);
  if (command.startsWith("skill")) return runSkill(command, values, log);
  return runConsoleSubcommand(command, input, values, log);
}
