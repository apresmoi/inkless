# pm290 — operator notes

Bluetooth CLI for the PM290 / Jieli thermal sticker printer.

**Scope.** This project is its own thing. It was born inside `glyphcss` as "print
a glyphcss render on a sticker", and that is still the reference use case — but
the printer is a general 1-bit thermal target and nothing here depends on
glyphcss. It currently lives at `glyphcss/printer` with its own git repo and
will move to a standalone public repo later. Do not couple it to glyphcss
internals; talk to it with bitmaps.

## Two transports, both proven

| Path | Host | Speed | Binary safe | Use for |
|---|---|---|---|---|
| BLE FF02 | macOS, anything with CoreBluetooth | ~3 s | no (NUL scrub) | line art, dithered images |
| Classic SPP | Linux/BlueZ (RFCOMM ch 1) | 0.06 s | yes | solid fills, anything |

BLE needs Jieli RcspAuth on AE01 first. **Classic SPP needs no auth at all** —
connect RFCOMM channel 1 and send TSPL.

macOS cannot do SPP: `IOBluetooth openRFCOMM` errors and `/dev/cu.PM290` opens
but never links. This is a macOS Bluetooth stack limitation, not the printer.

## Polarity — one convention everywhere

TSPL is **0 = burn, 1 = skip**, on BLE *and* SPP. Rasters are authored 1 = black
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
- `GAP 0 mm,0 mm` and a `\r\n` before `ALLEND` are both tolerated but not what
  the vendor app sends.

## BLE only: the NUL scrub

FF02 is a C-string pipe, so `00 / 0A / 0D / 1A` truncate the job and are
rewritten (`00→01` etc). Cost is content-dependent and measured:

- dithered photo — 424 of 17280 bytes, **1.5 % of ink**, invisible
- solid-fill chart — 1540 bytes, **8 % of ink**, visible stripes every 8 px

Solid-heavy art should go over SPP.

## Commands

```
./pm290 scan | probe | auth | calibrate | print <file|-> | selftest
./pm290 print img.png --ble      # force BLE
./pm290 print img.png --dry      # raster only -> /tmp/pm290/last.pbm
./pm290 print img.png --dark     # DENSITY 15
```

## Gotchas

- Do **not** send RCSP opcode 11 (switch-device) — kills BLE advertising until power cycle.
- USB CDC answers `ERROR0` to everything. It is a charging stub.
- Phone GATT and host GATT cannot share the printer.
- AE01 is RCSP only; FF02 is the TSPL pipe, after auth.
- Fast BLE writes = first-packet-only ink. Pace 48 B / 8 ms.
- Do not leave the CLI process running; it blocks the next scan.

Full lab notebook: `RESEARCH.md`.
