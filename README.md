<p align="center">
  <img src="docs/assets/inkless-hero.webp" width="1280" alt="inkless: printed labels on a green cutting mat: a parts bin label with a QR code, a name badge, a Wi-Fi QR label, a 3D pen piece with numbered edges, and an HP6-C cable flag.">
</p>

<p align="center">
  <strong>Print stickers and labels on cheap Bluetooth thermal printers.</strong><br>
  <a href="https://inkless.sh/">Website</a> · <a href="https://inkless.sh/label/">Label designer</a> · <a href="https://inkless.sh/formats/">Formats</a> · <a href="https://inkless.sh/blueprint/">Blueprint</a> · <a href="https://inkless.sh/introduction/">Docs</a> · <a href="CONTRIBUTING.md">Add your printer</a>
</p>

<p align="center">
  <a href="https://github.com/apresmoi/inkless/actions/workflows/ci.yml"><img src="https://github.com/apresmoi/inkless/actions/workflows/ci.yml/badge.svg" alt="Engine and CLI"></a>
  <a href="https://github.com/apresmoi/inkless/actions/workflows/website.yml"><img src="https://github.com/apresmoi/inkless/actions/workflows/website.yml/badge.svg" alt="Website"></a>
  <a href="https://www.npmjs.com/package/inkless"><img src="https://img.shields.io/npm/v/inkless?color=34b27f" alt="npm"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-34b27f" alt="MIT"></a>
</p>

Small thermal sticker and label printers are cheap, fast and never need ink, but they only
work through their phone apps. inkless talks to them directly over Bluetooth, from your
browser, your terminal or your coding agent. No vendor app, account or cloud.

- **Label designer:** text, images, QR codes, barcodes, shapes and freehand drawing, laid
  out at real size with a grid, margins and alignment. What you see is the exact 1-bit print.
- **Formats:** 17 ready-made layouts (parts bin, cable flag, Wi-Fi QR, asset tag, name
  badge, A4 checklist and more) with fields to fill in. Save your own, and share them as links.
- **Image studio:** turn a photo into something a thermal printer can burn: dithering,
  edges, outlines or halftone.
- **Blueprint:** cut a 3D model into flat numbered pieces, printed on labels, that you
  trace with a 3D pen and assemble.
- **Agents:** your coding agent designs a label, opens it in a local console, waits while
  you adjust it, and prints only when you approve.

## Supported printers

| Printer | Paper | Terminal (macOS, Linux) | Browser |
| --- | --- | --- | --- |
| **PM290** (also sold as Labelnize, TYPONOS) | 48 mm print on 54 mm sticker rolls, any length | ✅ Prints | ✅ Prints through `inkless console` |
| **HP6-C** | 36 x 12 mm labels on 12 mm tape | ✅ Prints | ✅ Through `inkless console` |
| **JD-166** (JADENS, PD-A4, PeriPage A40) | 208 mm print on A4 / US Letter sheets or rolls | ✅ Prints (pairing-free BLE on Mac, or SPP) | ✅ Through `inkless console` |

Got another one? [Add it](CONTRIBUTING.md#add-a-printer). Most of these printers share the
same Bluetooth link, so a new one is mostly its job format.

## Quick start

**In the browser:** open [inkless.sh/label](https://inkless.sh/label/), design a label, press
Connect and print. On a Mac, or in Safari or Firefox, run `npx inkless console` first and the
website prints through it; Chrome and Edge elsewhere connect straight to the printer.

**In the terminal** (Node 22 or newer, macOS, Windows or Linux): pair the printer in your Bluetooth
settings, turn it on and close its phone app.

```sh
npx inkless preview photo.jpg                            # exact black-and-white PNG, no printer
npx inkless check                                        # is the printer there? prints nothing
npx inkless print photo.jpg                              # print, wait until it finishes
npx inkless print --format parts-bin --set name="M4 NUTS" --set bin=12
npx inkless blueprint duck.glb --method unfold --size 120 --out duck.json
npx inkless printers                                     # supported and paired printers
```

Add `--printer hp6 --address <MAC>` for the HP6-C: it forgets its pairing whenever its
phone app connects, so select it by address. On macOS a small background app holds the
Bluetooth link and asks for permission on first use; on Linux inkless uses BlueZ.

## With your coding agent

```sh
npx inkless skill install        # any coding agent that reads skills
```

Then ask for a label. The agent drafts it, opens the console in your browser and waits:

```sh
npx inkless console show label.json   # the agent puts its label on a local page
npx inkless console wait              # waits while you edit, then reads your changes
```

You move things around, the agent sees every edit, and nothing prints until you press
Approve. The [skill](skills/inkless/SKILL.md) is the full guide for agents.

## How it works

```text
      ┌───────┐
      │  3D   │──┐
      │ model │  │
      └───────┘  │
                 │
     ┌─────────┐ │                                     ┌────────┐
     │ Photo,  │ │ ┌────────┐  ┌───────┐  ┌─────────┐  │  Mac,  │  ┌─────────┐
     │ text or │─┼─▶ Design │──▶ 1-bit │──▶ Printer │──▶  Linux │──▶ Printer │
     │ format  │ │ │  file  │  │ dots  │  │   job   │  │   or   │  └─────────┘
     └─────────┘ │ └────────┘  └───────┘  └─────────┘  │ Chrome │
                 │                                     └────────┘
     ┌─────────┐ │
     │  Agent  │─┘
     │ console │
     └─────────┘
```

Everything becomes one [design file](https://inkless.sh/reference/design-format/), rendered
to the exact dots the printer burns, then turned into that printer's job. One shared print
session sends it, over the Mac helper, BlueZ on Linux or Web Serial in Chrome, and reports
success only when the printer says it finished. Nothing is retried on its own. Protocol
notes are in [RESEARCH.md](RESEARCH.md).

## Repository

| Path | What |
| --- | --- |
| [`packages/inkless`](packages/inkless) | The `inkless` npm package: engine, CLI, Bluetooth helpers |
| [`packages/console`](packages/console) | The React console: label designer, image studio, blueprint |
| [`site`](site) | The website at inkless.sh, with the console and the docs |
| [`skills/inkless`](skills/inkless) | The agent skill |

```sh
make check                    # every engine and CLI test, no printer needed
npm test -w @inkless/console  # console tests
cd site && npm run dev        # the website on http://localhost:4321
```

## Credits

Born as "print a [glyphcss](https://github.com/apresmoi/glyphcss) render on a sticker".
[nelko-p21-print](https://github.com/merlinschumacher/nelko-p21-print) was useful prior
work on a sibling printer. MIT licensed.
