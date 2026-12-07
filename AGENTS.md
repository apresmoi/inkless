# inkless operator notes

Node CLI (`packages/inkless`) for 1-bit Bluetooth thermal printers: the PM290 / Jieli
sticker printer, the HP6-C label maker, and the JADENS JD-166 portable A4 printer.

## Layout

- `packages/inkless/src/core`: browser-safe engine shared by CLI, console and site:
  rasters and dithering, each printer's job builder and reply parser, and
  `runSession` (hello, paced bytes, completion). All protocol logic lives here.
- `packages/inkless/src/node`: CLI, artwork loading (`@napi-rs/canvas`), transports.
- `packages/inkless/native/macos`: Objective-C helper app, a dumb byte pipe over a
  Unix socket. `native/linux/rfcomm.py`: the same pipe over stdio with BlueZ.
- Helper frames: `[type][uint32 BE length][payload]`; W write, Q quit, O opened,
  A ack, D printer bytes, L device list, E error.
- `src/core/design`: the design document (`schema.js`) and its renderer, filters,
  QR and Code 128. `src/core/blueprint`: 3D model to numbered pen pieces on labels.
- `src/node/console`: the `inkless console` server (localhost, SSE, long-poll
  `wait`); it serves `packages/console/dist`.
- `packages/console`: the React console (label designer, image studio,
  blueprint) with two connections: agent (CLI server) and browser (Web Serial).
- `site/`: Astro + Starlight website that embeds the console for browser
  printing. Published at https://inkless.sh (GitHub Pages, custom domain, `site/public/CNAME`).
- `skills/inkless`: the agent skill; `.claude-plugin`, `.codex-plugin`,
  `install.mjs` package it. `design/CONTRACT.md` records the module contracts.

**Scope.** This project is its own thing. It was born inside `glyphcss` as "print
a glyphcss render on a sticker", and that is still the reference use case, but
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
`make` builds the helper (`npm run build:macos`); the CLI launches it through
`open` and talks to it over a socket in `/tmp`. Pair in Mac
Bluetooth settings, close the phone app, and allow the helper's Bluetooth
permission. Rebuilding its ad-hoc signature may prompt again.

## HP6-C (second printer)

A 12 mm label maker on the same Classic SPP transport, different protocol.
Frames are `64 cmd seq len16le payload 00 00 00 00 9b`; replies add a checksum
and a `34 12` magic before the terminator. A job is speed `0a 19`, density
`09 <5|9|13>`, start `03 02 20 03`, `02 0b 00`, the raster in `00` frames of
288 bytes, then end `03 01 20 03`.

- The raster is 96 dots (12 bytes) per row, **1 = burn** (no inversion, unlike
  TSPL), and the label reads a quarter turn from the row order.
- 288 rows = 36 mm. Longer rasters print past the label's end; the printer adds
  its own ~2 mm margin at each end and ~1 mm along each edge.
- Select it by `--address`: it forgets its link key when the phone app
  re-pairs, so macOS reports it unpaired while it still answers.
- The helper opens the baseband connection before RFCOMM for this printer;
  without it the channel open fails and the SDP query hangs.
- Handshake is the serial query `12` and its `f2` reply. A print is complete
  when a status frame (`ff`) reports printing and a later one reports idle
  (payload byte 3, bit `0x08`).

## JD-166 (third printer, A4 portable)

A 203 dpi JADENS portable A4 / US Letter thermal printer (`JD-166`, PeriPage
A40 / `PD-A4` protocol family, CUPS `cupsModelNumber: 24`). Verified on real
hardware (FW `V2.0.2`, serial `D4352B382601061`, 2026-12-07).

- Transports: BLE (`FF00`/`FF02`/`FF01`/`FF03`, advertised as `JD-166_XXXX_BLE`,
  flow chunk 185 bytes, zero OS pairing required on macOS), Classic BT SPP
  (RFCOMM channel 1, `SPP slave`, `JD-166_XXXX`), and USB Printer Class
  (`0x353D:0x127D`, bulk OUT `0x01`, bulk IN `0x81`).
- Raster is 208 bytes/row = 1664 dots = 208 mm at 8 dots/mm, **1 = burn**
  (no inversion, MSB first), leaving 1 mm margin on each side of 210 mm A4 paper.
- Framing matches official `CPrinterPeriPage`: start `10 ff fe 01`, media
  `10 ff 10 03 <00 fold|01 roll|02 gap|03 perforated>`, init `1b 40 00`,
  density `10 ff 10 00 <0..4>` (default 2, replies `4f 4b`), align `1b 61 01`,
  compressed raster `1f 00 <w_u16be> <h_u16be> <len_u32be> <raw DEFLATE windowBits=10 + big-endian Adler-32>`,
  optional feed `1b 4a <n>`, end-of-page `10 50` (roll) or `1d 0c` (fold/mark),
  and end job `10 ff fe 45`.
- Handshake is `10 ff 70` (pipe-delimited device info with MACs, firmware, SN,
  and battery). Completion is `0xaa` (after `fb 00` printing status; `fb 02`
  idle follows ~3.1 s later, so `settleMs` is 3500 ms).
- `windowBits = 10` (max LZ77 distance 1024) is mandatory so the printer MCU's
  small inflate buffer never overflows. Core uses pure-JS `deflateWindow10`.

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
- Each label carries 12 mm of blank rows after it: the tear edge sits about
  10.5 mm past the head, and without them the label's end stays inside.
- After a label completes, the printer drops a new job for about 1 s (0.5 s fails,
  1 s works); labels on one link are sent 1.5 s apart.
- The shared job builder matches the captured app framing: no GAP command,
  no separator before `ALLEND`, and `ALLEND\r\n\r\n` at the end.

## Commands

```
make                                   # npm install + build the macOS helper
npx inkless help
npx inkless printers                   # supported + paired
npx inkless check                      # PM290 CONFIG query, no print
npx inkless check --printer hp6 --address <MAC>   # HP6-C serial query, no print
npx inkless check --printer jd166                 # JD-166 device info over BLE, no print
npx inkless preview img.png            # exact 1-bit PNG -> /tmp/inkless/preview.png
npx inkless print img.png --printer hp6           # 36x12 mm label
npx inkless print --format a4-checklist           # JD-166 A4 checklist over BLE
npx inkless print img.png --dark       # DENSITY 15
npx inkless print img.png --export-job /tmp/inkless/job.bin  # bytes only
make check                             # every test, no printer
```

Linux is verified for both the PM290 check and a full print on LeDeluge (the
4090 box, 2026-12-06); a portable Node and a copy of the package live in
`~/inkless-test` there.

Windows prints through the outgoing COM port Windows creates for a paired SPP
printer (`native/windows/spp.ps1`, PowerShell plus .NET SerialPort, no extra
dependencies). Verified 2026-12-06: a PM290 check and a full print from a
Windows 11 VM on LeDeluge (`~/windows-vm`, dockur/windows with the box's Intel
Bluetooth passed through; it takes that radio from Linux while running). Over
SSH, WinRT pairing fails; `BluetoothAuthenticateDeviceEx` plus
`BluetoothSetServiceState` for SPP pairs it. A default execution policy blocks
`npm.ps1`, so use the `.cmd` shims there.

## Gotchas

- Do **not** send RCSP opcode 11 (switch-device): it kills BLE advertising until power cycle.
- USB CDC answers `ERROR0` to everything. It is a charging stub.
- The phone app and host cannot hold the printer together.
- Release the printer connection when finished.
- A print requires the hello reply, all job writes, and a fresh completion
  (`6300`, or HP6-C printing then idle); no automatic retry or BLE fallback.
  Writes are 512-byte chunks paced 3 ms apart, capped at the RFCOMM MTU.

Retained findings: `RESEARCH.md`.

## Website and checks

Use published glyphcss packages, never imports from the parent checkout.
The site is served at the root of https://inkless.sh. Internal links must
use `withBase` (SITE_BASE can still move it under a sub-path). The local build and Pages artifact checker must pass.

`make check` runs the package tests without hardware: captured-job parity
(PM290 app captures, HP6-C against the hardware-verified Swift output in
`test/fixtures/hp6c`), reply parsers, the helper socket protocol with a fake
helper, and the CLI. `site` runs Node unit tests and Vitest UI tests via
`npm test`; `npm run check`, `npm run build`, and `npm run check:pages` cover
types and the deployable artifact. Never substitute a mock connection for a
physical browser-print check.

After reinstalling dependencies, restart the dev server. Run
`npm run check:dev -- <page-url>` to verify the emitted island URLs and their
JavaScript dependencies; an HTML 200 alone does not prove the editor loads.
