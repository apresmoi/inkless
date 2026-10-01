# pm290 — operator notes

Bluetooth CLI for the PM290 / Jieli thermal sticker printer.

**Scope.** This project is its own thing. It was born inside `glyphcss` as "print
a glyphcss render on a sticker", and that is still the reference use case — but
the printer is a general 1-bit thermal target and nothing here depends on
glyphcss. It currently lives at `glyphcss/printer` with its own git repo and
has a standalone public repository. Do not couple it to glyphcss
internals; talk to it with bitmaps.

## Classic Bluetooth SPP

**Hardware check (2026-09-10):** native macOS reference labels matched the
phone. BLE wrapped horizontally; its experiments have been removed.

The CLI uses native SPP. The website uses Web Serial Bluetooth SPP; physical
browser validation is pending. Both preserve binary raster data. SPP needs no
Jieli authentication. Use the paired standard SPP service (RFCOMM channel 1 on
the tested printer).

macOS SPP works through a LaunchServices-launched background app with an
NSApplication main run loop. Direct terminal launches and `/dev/cu.PM290`
failed; the earlier blanket claim that macOS cannot do SPP was wrong.
`make` builds the helper; the CLI launches it automatically. Pair in Mac
Bluetooth settings, close the phone app, and allow the helper's Bluetooth
permission. Rebuilding its ad-hoc signature may prompt again.

## Polarity

TSPL is **0 = burn, 1 = skip**. Rasters are authored 1 = black
and inverted exactly once on the way out. There is no per-transport polarity
difference (an earlier note claiming one was wrong).

## The job

```
SIZE 54.0 mm,<height/8> mm
DIRECTION 0,0
DENSITY 10
CLS
PRINT 1
BITMAP 0,0,48,<height>,1,<data>ALLEND
```

- `PRINT 1` **before** `BITMAP`, once. `BITMAP` starts the head; a trailing
  `PRINT` prints a second copy.
- `SIZE` height must equal `bitmap dots / 8` exactly, or the buffer replays.
- 48 bytes/row = 384 dots = 48 mm at 203 dpi.
- The shared job builder matches the captured app framing: no GAP command,
  no separator before `ALLEND`, and `ALLEND\r\n\r\n` at the end.

## Commands

```
make
./pm290 help
./pm290 spp                    # Classic CONFIG query, no print
./pm290 print img.png --dry      # raster only -> /tmp/pm290/last.pbm
./pm290 print img.png --dark     # DENSITY 15
./pm290 print img.png --export-job /tmp/pm290/job.bin  # SPP bytes; no connection
make check-parity               # compare two captured app jobs; no printing
```

## Gotchas

- Do **not** send RCSP opcode 11 (switch-device) — kills BLE advertising until power cycle.
- USB CDC answers `ERROR0` to everything. It is a charging stub.
- The phone app and host cannot hold the printer together.
- Release the printer connection when finished.
- SPP requires a CONFIG reply, all job writes, and a new `6300` completion;
  no automatic retry or BLE fallback. Each write is capped at the RFCOMM MTU.

Retained findings: `RESEARCH.md`.

## Website and checks

Use published glyphcss packages, never imports from the parent checkout.
The Astro site uses `/pm290/` as its GitHub Pages base. Internal links must
use `withBase`. The local build and Pages artifact checker must pass.

`make check` verifies native lifecycle, raster output and captured parity
without hardware. `site` runs Node unit tests and Vitest UI tests via
`npm test`; `npm run check`, `npm run build`, and `npm run check:pages` cover
types and the deployable artifact. Never substitute a mock connection for a
physical browser-print check.

After reinstalling dependencies, restart the dev server. Run
`npm run check:dev -- <page-url>` to verify the emitted island URLs and their
JavaScript dependencies; an HTML 200 alone does not prove the editor loads.
