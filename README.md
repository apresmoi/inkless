<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/inkless-hero-light.webp">
  <img src="docs/assets/inkless-hero.webp" width="1200" height="480" alt="inkless: a PM290 sticker printer feeding out a strip with glyph art of a cube, an HP6-C label maker with an 'inkless' label coming out of its side, and two loose glyph-art stickers on the table.">
</picture>

### Print stickers and labels on cheap Bluetooth thermal printers.

[Website](https://apresmoi.github.io/inkless/) · [Docs](https://apresmoi.github.io/inkless/introduction/) · [Gallery](https://apresmoi.github.io/inkless/gallery/) · [Add your printer](CONTRIBUTING.md)

[![CI](https://github.com/apresmoi/inkless/actions/workflows/ci.yml/badge.svg)](https://github.com/apresmoi/inkless/actions/workflows/ci.yml) [![MIT](https://img.shields.io/badge/licence-MIT-f2b544)](LICENSE)

Those little sticker and label printers are cheap, fast and never need ink, but they only
work through their phone apps. inkless talks to them directly over Bluetooth: give it an
image or some text and it prints, from your terminal, your browser or your coding agent.

Every printer speaks its own protocol. Each one here was worked out from captures of its
own app and checked against them byte for byte. No vendor app, account or cloud.

## Supported printers

| Printer | Paper | Terminal (macOS, Linux) | Browser |
| --- | --- | --- | --- |
| **PM290** (also sold as Labelnize, TYPONOS) | 384 dots, 48 mm print on 54 mm sticker rolls | ✅ Prints | 🧪 Built, not yet tried on hardware |
| **HP6-C** | 36 x 12 mm labels on 12 mm tape | ✅ Prints | Not yet |

Got a different one? [Add it](CONTRIBUTING.md#add-a-printer). Most of these printers share
the same Bluetooth transport, so a new one is mostly a matter of its job format.

## Print from your terminal

Node 22 or newer. Pair the printer in your Bluetooth settings, turn it on, and close its
phone app (only one of them can hold the printer).

```sh
npx inkless preview photo.jpg
npx inkless check
npx inkless print photo.jpg
```

`preview` saves the exact black-and-white result to `/tmp/inkless/preview.png` without
connecting, `check` asks the printer to answer without printing, and `print` prints and
waits until the printer says it finished.

- `print` takes images, text files, quoted text (`"line one\nline two"`), or `-` for stdin.
- `--style floyd|atkinson|ordered|threshold` picks how grays become dots.
- `--size 48x30` makes a fixed-size label on the PM290 roll; `--dark` and `--light` change the burn.
- `--printer hp6` targets the HP6-C. Artwork is fitted to the label and turned a quarter turn.
  Select it with `--address`: it forgets its pairing when the phone app connects.
- `npx inkless printers` lists the supported printers and the ones you have paired.

On macOS a small background app holds the Bluetooth connection; the first run asks for
Bluetooth permission. On Linux, pair with `bluetoothctl` and inkless uses BlueZ directly.

## Print from your browser

The [website](https://apresmoi.github.io/inkless/) dithers an image to the paper's real
1-bit preview, renders [glyphcss](https://github.com/apresmoi/glyphcss) shapes, WordArt and
3D scenes, and saves a PNG or prints over Web Serial Bluetooth. Nothing leaves your browser.

```sh
cd inkless/site
npm ci
npm run dev
```

Open the local URL with `/inkless/` appended.

## Print from your coding agent

```sh
npx inkless skill install
```

The [inkless skill](skills/inkless/SKILL.md) teaches Claude Code, Codex and other agents
to design, preview and print. Ask for a label and your agent opens the console for you:

```sh
npx inkless console show label.json   # the agent puts its label on a local page
npx inkless console wait              # and waits while you edit it and press Approve
```

You change the label in the browser, the agent sees every edit, and nothing prints until
you approve. The same console runs on the website, connected straight to your printer.

## How it works

```mermaid
flowchart LR
  input[Image, text or artwork] --> raster[1-bit raster at the printer's size]
  raster --> job[Printer job: TSPL for PM290, framed binary for HP6-C]
  job --> session[Shared print session: hello, paced bytes, done]
  session --> pipe[macOS helper, Linux BlueZ or Web Serial]
  pipe -->|Classic Bluetooth SPP| printer[Printer]
  printer -->|replies| session
```

The job is only reported as printed when the printer says so. Failed prints are never
retried on their own. Protocol notes and how each one was found are in
[RESEARCH.md](RESEARCH.md).

## Checks

```sh
make check
cd site && npm ci && npm test && npm run check && npm run build && npm run check:pages
```

`make check` installs dependencies, builds the macOS helper and runs every test with no
printer needed: the captured app jobs are rebuilt byte for byte, and both printers'
replies, the Bluetooth helper protocol and the commands are covered. The site checks
cover its tests, types and the deployable build.

## Credits

Born as "print a [glyphcss](https://github.com/apresmoi/glyphcss) render on a sticker".
[nelko-p21-print](https://github.com/merlinschumacher/nelko-p21-print) was useful prior work
on a sibling printer. MIT licensed.
