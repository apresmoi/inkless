# inkless build contract (2026-12-05)

Five builders work in parallel on separate folders. This file is the agreement
between them. Read it fully before writing code. Do not edit files you do not own;
if you need a change in someone else's area, say so in your final report.

## Product

inkless prints stickers and labels on cheap Bluetooth thermal printers (PM290: 48 mm
wide roll, any length; HP6-C: fixed 36 x 12 mm labels) from a terminal, a browser or a
coding agent. One React **console** has three tools:

1. **Label designer**: text, images, shapes, QR, barcode, lines on the label at real
   size; layers; per-printer size; 1-bit preview; print.
2. **Image studio**: upload an image, turn it into something printable: dither
   (floyd, atkinson, ordered), threshold, edges, outline ("vectorize"), halftone;
   brightness, contrast, gamma, invert; see it at the printer's real size; send it to
   the label designer or print it.
3. **Blueprint**: load a 3D model (STL/OBJ, or a built-in demo), cut it into flat
   pieces (slotted cross-sections or stacked layers), drawn as outline, solid or ribs
   for a 3D pen; each piece is numbered in its middle and tiled across as many labels
   as needed with alignment marks; a 3D view and assembly steps show how it goes
   together.

The console runs in two places:
- **CLI** (`inkless console`): served on localhost by the CLI. An agent pushes a
  design, the human edits it live, the agent sees the edits, the human approves, the
  host prints. Chat panel for agent and human messages.
- **Website** (GitHub Pages, `site/`): the same console, connected to the printer from
  the browser over Web Serial Bluetooth. No agent panel.

The visual design is `design/mocks/mocks.html` (approved by the user, **dark mode**):
near-black panels, dark green cutting mat with a mm grid as the canvas, labels drawn
as white paper at real size, one accent: the mat green, lighter, `#34b27f` (was orange until 2026-12-06), Instrument Sans + IBM Plex
Mono. Logo: `design/logo/inkless-mark.svg` and `inkless-logo.svg` (printer ghost, with
an orange ink drop over the "l"). It must NOT look like glyphcss (no amber terminal
style, no `[brackets]` title).

## Repository layout and owners

| Path | Owner |
| --- | --- |
| `packages/inkless/src/core/design/**` (render, filters, codes) + its tests | design builder |
| `packages/inkless/src/core/blueprint/**` + its tests | blueprint builder |
| `packages/console/**` | console builder |
| `packages/inkless/src/node/**`, `packages/inkless/bin/**`, `skills/**`, `.claude-plugin/**`, `.codex-plugin/**`, `install.mjs`, `skill/**` | CLI builder |
| `site/**` | website builder |
| everything else (root files, README, CI, contract stubs) | lead (me) |

Contract stubs already exist and must keep their exported names and signatures:
`packages/inkless/src/core/design/{schema,render,filters,codes}.js`,
`packages/inkless/src/core/blueprint/index.js`, `packages/console/src/connection.ts`.
`schema.js` is final; read it for the design document format.

`packages/inkless/src/core/index.js` already re-exports everything; import from
`"inkless"` (core, browser-safe) or `"inkless/node"` (Node only).

Dependencies are installed at the root (npm workspaces). **Do not run npm install
or add dependencies.** Available: react 19, react-dom, three 0.187, vite 8,
@vitejs/plugin-react, vitest 4, jsdom, @testing-library/react, typescript 6, astro 7,
@astrojs/react, @astrojs/starlight, @napi-rs/canvas (Node), qrcode-generator 2.0.4.
If you truly need another package, stop and say so in your report.

## Shared engine (exists, tested; do not change behaviour)

`packages/inkless/src/core`: `bits.js` (gray, adjust, dither styles, pack, PBM),
`printers/{pm290,hp6}.js` (each printer: `media`, `fit`, `buildJob({bits,width,height,density})`,
`handshake`, `createReplies()`, `density({dark,light})`), `session.js`
(`runSession({ transport, printer, job, onStatus })` with a transport
`{ write(bytes): Promise<void>, onData(fn), mtu? }`).

Printing a design = `renderDesign(design, kit)` -> pages of bits -> for each page
`printer.buildJob(page)` -> `runSession`.

## Console package API (`@inkless/console`)

```ts
export function InklessConsole(props: {
  connection: Connection;               // see src/connection.ts
  initialTool?: "label" | "image" | "blueprint";
  initialDesign?: Design;
  showAgentPanel?: boolean;             // true in the CLI, false on the website
  onToolChange?: (tool) => void;
}): JSX.Element;
export function createAgentConnection(baseUrl?: string): Connection;  // CLI server client
export function createBrowserConnection(): Connection;               // Web Serial
export type { Connection, ConnectionState } from "./connection";
```
Styles: `@inkless/console/styles.css` (tokens + console). The site imports it.
`packages/console` also has a Vite app (`index.html`, `src/main.tsx`) that mounts
`<InklessConsole connection={createAgentConnection()} showAgentPanel />`;
`npm run build -w @inkless/console` must output `packages/console/dist`, which the CLI
serves. Use relative asset paths (`base: "./"`).

Web Serial transport (console builder): request a port with
`{ filters: [{ bluetoothServiceClassId: 0x1101 }] }`, open at 9600 baud, wrap its
readable/writable as a core transport, then `runSession`. The old site code in
`site/src/lib/printer.js` shows the Web Serial details that worked.

## Console server HTTP API (CLI builder implements; console builder's agent connection consumes)

Base: `http://127.0.0.1:<port>`; default port 4380 (next free if taken).

| Method | Path | Body / query | Result |
| --- | --- | --- | --- |
| GET | `/api/state` | | `{ rev, design, messages, status, printer: { id, status, message? }, agentName }` |
| GET | `/api/events` | | Server-Sent Events; event `state` with the same JSON on every change |
| PUT | `/api/design` | `{ design, from: "human" \| "agent" }` | `{ rev }` (rev increments) |
| POST | `/api/messages` | `{ from, text }` | `{ rev }` |
| POST | `/api/approve` | `{ print: boolean }` | `{ rev }`; status `approved`, then `printing` -> `printed` or `error` |
| POST | `/api/printer/check` | `{ printer?: "pm290" \| "hp6", address? }` | `{ ok, message }` |
| GET | `/api/wait` | `?since=<rev>&until=approved\|any&timeout=<s>` | long poll: first state with rev > since matching `until`, or 204 on timeout |
| GET | `/*` | | the built console (`packages/console/dist`, or `console-dist` in the published package) |

`status` values: `editing`, `approved`, `printing`, `printed`, `error`.
Messages: `{ id, from: "agent" | "human" | "system", text, at }`.

## CLI commands (CLI builder)

Existing and kept: `print`, `preview`, `check`, `printers`. `print` and `preview`
also accept a design file (`*.json` with `"version": 1`), rendering every page.

New:
```
inkless console [design.json|image|text] [--port N] [--no-open] [--printer ..]
      start the console server in the foreground and open the browser
inkless console show <design.json|image|text>   agent: push a design (starts a server in the background if none is running)
inkless console say "<text>"                    agent: post a chat message
inkless console wait [--until approved|any] [--timeout 600]
      agent: block until the human approves (or anything changes); prints JSON {event, rev, status, design, messages}
inkless console get [--out design.json]         current design
inkless console stop
inkless blueprint <model.stl|obj> [--method slotted|stacked] [--fill outline|solid|ribs] [--height 120] [--out design.json] [--preview dir]
inkless skill install [--agent claude|codex|all]  copy the skill into the agent's skills folder
```
The running server is found through `~/.inkless/console.json` (`{ port, pid, startedAt }`).

## Skills (CLI builder)

Model it on https://github.com/apresmoi/glyphcss-diagrams (read its `.claude-plugin`,
`.codex-plugin`, `skills/`, `install.mjs`). The inkless skill must be a complete guide
for agents: preview vs print, the console loop (show -> wait -> read edits -> print),
designs as JSON with examples, blueprints, printers and their sizes, failures.

## Rules for everyone

- Plain everyday words in all UI text and docs. No em dashes anywhere.
- Lean code, no dead code, no speculative abstractions. Match surrounding style.
- Tests: add focused tests for what you build and run them. `npm test -w inkless`
  (node:test) for the inkless package; `npm test -w @inkless/console` (vitest) for
  the console; the site has `npm test`, `npm run check`, `npm run build`,
  `npm run check:pages` (run from `site/`).
- Never print on a real printer, never push, never publish, never commit. The lead
  commits.
- Browsers are headless if you use one.

---

# Round 2 (2026-12-05): label formats and better blueprints

Two builders in parallel. Same rules as above (no installs, no commits, no printing,
plain words, no em dashes). Shared files (`packages/inkless/src/core/index.js`,
`packages/inkless/src/node/cli.js`, `packages/console/src/InklessConsole.tsx`,
`skills/inkless/SKILL.md`, site docs sidebar in `site/astro.config.mjs`) may be
touched by both: use small targeted Edit calls there, never rewrite the whole file,
and re-read right before editing. Everything else stays inside your own area.

The spice example is gone; the default example is a parts bin label. Never use
spices, paprika or food jars as examples.

## A. Formats builder: label formats library, agent hand-off
- A **format** is a reusable label layout: `{ id, name, description, formFactor:
  "square"|"wide"|"tall"|"round"|"tape"|"sheet", size: { widthMm, heightMm },
  printers: PrinterId[], fields: [{ key, label, example }], design }` where text, qr and
  barcode values in `design` may contain `{{key}}` placeholders. Core module
  `packages/inkless/src/core/formats/` (browser-safe): the built-in library (about 12
  starters: parts bin, cable flag, shipping address, name badge, Wi-Fi QR, file folder,
  price tag, plant marker, asset tag, storage box, book spine, freezer date, plus at
  least one HP6-C tape format; no spice jars), `listFormats()`, `getFormat(id)`,
  `fillFormat(format, values, { printer? })` -> Design (adapting to a printer it fits),
  `formatFromDesign(design, meta)` to save a custom one, validation.
- Console: a gallery to start from a format (thumbnails rendered with the real
  renderer, filter by printer and form factor), fill its fields in a side form, "Save
  as format" (CLI: server API; website: browser storage), "Send to agent" in agent mode
  (pushes the design and posts a human message so `console wait --until any` returns),
  and on the website "Copy for agent" (copies the design JSON plus the command to use
  it) and a share link that carries the design in the URL hash (compressed), so an
  agent can hand a human a ready console link.
- CLI: `inkless formats` (list), `inkless formats show <id>`, `inkless print|preview
  --format <id> --set key=value ...`, `inkless console show --format <id> --set ...`,
  `inkless formats save <design.json> --name ...` into `~/.inkless/formats/`; server
  `GET /api/formats`, `POST /api/formats`; `console link <design.json>` prints a website
  share link (base `https://inkless.sh`, `INKLESS_SITE` env overrides).
- Site: a public Formats gallery page linking into the label tool with a format
  loaded; docs page "Label formats". Skill: how agents pick, fill and hand off formats.

## B. Blueprint builder: any 3D model, more cutting methods, real scale
- Load OBJ (+MTL ignored), STL, GLB/glTF and VOX with `@glyphcss/core` (installed:
  `parseObj`, `parseStl`, `parseGltf`, `parseVox`, `loadMesh`); convert its result to the
  blueprint `Mesh` triangle soup. Keep `parseStl`/`parseObj` exports working.
- Methods: `slotted` (have), `stacked` (have), `radial` (vertical planes around the
  centre axis, slotted where they meet a ring or each other) and `unfold` (papercraft
  style: low-poly the mesh, unfold faces into flat nets with numbered matching edges
  so the pen traces each net and edges with the same number are welded). Keep the
  egg-crate/crdbrd ideas from the research (Hildebrand et al. 2012, Schwartzburg and
  Pauly 2013, McCrae et al. 2011) in mind; our own implementation.
- Scale: real object size set by its largest side or by height, in mm; label size
  chosen from the printers (PM290 48 mm roll at any length, fixed tiles like 48x48 or
  48x30, HP6-C 36x12); pieces tile across labels to fit. A 200 mm duck on 48x48 labels
  must tile correctly; a 50 mm duck must fit whole pieces.
- Console blueprint tool: file picker accepts all formats, method picker, size and label
  controls, counts ("24 labels"), 3D view shows radial and unfold results sensibly.
- CLI `inkless blueprint`: `--method slotted|stacked|radial|unfold`, `--size <mm>`
  (largest side) or `--height <mm>`, `--label 48x48|48x30|roll|hp6`.
