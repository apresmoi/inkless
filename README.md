# pm290

Talk to a **PM290 / Labelnize / TYPONOS** mini Bluetooth thermal sticker printer
without the vendor app — from a laptop, from a script, or from a coding agent.

These are cheap 48 mm Jieli-based label printers sold under a dozen brands. They
ship an Android/iOS app and nothing else: no drivers, no documented protocol,
and a USB port that answers `ERROR0` to everything. This repo is a working CLI
plus the reverse-engineering notes behind it.

Both Bluetooth paths are implemented and confirmed printing.

## Status

| Path | Host | Auth | Speed | Binary safe |
|---|---|---|---|---|
| BLE GATT (`FF02`) | any CoreBluetooth host | Jieli RcspAuth | ~3 s / label | no — see NUL scrub |
| Classic SPP (RFCOMM ch 1) | Linux / BlueZ | **none** | 0.06 s / label | yes |

Classic SPP needs no authentication at all: connect RFCOMM channel 1 and write
TSPL. BLE needs the Jieli handshake first.

macOS cannot do the SPP path — `IOBluetooth` will not establish the channel and
`/dev/cu.PM290` opens without ever linking. That is a macOS limitation; Linux
connects first try.

## Quick start

```sh
make
./pm290 scan
./pm290 calibrate                 # 384x240 test chart
./pm290 print picture.png
./pm290 print picture.png --dry   # raster only, no printing
```

Piping ASCII art in works too:

```sh
echo "hello" | ./pm290 print -
```

## Protocol

The printer speaks a **TSPL2** subset. 203 dpi, 384 printable dots = 48 bytes
per row = 48 mm on 54 mm stock.

```
SIZE 54.0 mm,<height/8> mm
DIRECTION 0,0
DENSITY 10
CLS
PRINT 1
BITMAP 0,0,48,<height>,1,<width_bytes * height raw bytes>ALLEND
```

Hard-won details:

- **`PRINT 1` comes before `BITMAP`.** `BITMAP` itself starts the head; a
  trailing `PRINT` prints a second copy.
- **`SIZE` height must equal `bitmap dots / 8` exactly.** Anything taller
  replays the buffer and prints part of the image twice.
- **Bit polarity is `0 = burn, 1 = skip`** — the same on both transports.
- `ALLEND` follows the bitmap bytes directly, with no separator.

### The NUL scrub (BLE only)

The BLE characteristic `FF02` is a C-string pipe: a `0x00` byte in the bitmap
terminates the job. Bytes `00 / 0A / 0D / 1A` are rewritten (`00 → 01` …) so the
stream survives. That drops one dot per affected byte, and the cost depends
entirely on content:

| Content | Bytes rewritten | Ink lost |
|---|---|---|
| Dithered photo | 424 / 17280 | **1.5 %** — invisible |
| Solid-fill test chart | 1540 / 11520 | **8 %** — visible stripes every 8 px |

Line art and dithered images are fine over BLE. Large solid-black areas should
go over classic SPP, which is binary-safe.

### Flow control

BLE `writeWithoutResponse` has none — pace writes at one row (48 bytes) per
~8 ms or only the first packet burns. Classic SPP uses RFCOMM credit-based flow
control, which the Linux kernel handles for you: a 17 kB job goes out in 0.06 s
with no pacing at all.

### Don't

- Send RCSP opcode 11 (`switch-device`). It parks the printer classic-only and
  BLE advertising stops until a power cycle.
- Bother with the USB CDC port. It is a charging stub.

## Clean-room auth

The BLE path needs Jieli's `RcspAuth` challenge/response. The vendor ships it in
a native library, and this repo **does not redistribute that binary** — it is
third-party proprietary code.

It also turns out not to be secret: the library contains the standard **SAFER+**
exponent and log tables, and its exported symbols are `function_E1test` and
`function_E21` — the Bluetooth Core Specification's legacy pairing primitives
(Vol 2, Part H). The call is plain `E1(K, RAND, BD_ADDR) -> SRES || ACO` with a
key and BD_ADDR baked into the vendor library.

`site/src/lib/jl-auth.js` reimplements it from the specification in
dependency-free JavaScript. It is verified against 24 committed vectors
(`test/e1-vectors.json`, `node --test test/e1.test.mjs`) and reproduces the
vendor library's output on freshly generated inputs as well.

The Swift CLI still shells out to the vendor library for its own BLE handshake;
porting the same routine into Swift would remove that last dependency. The SPP
path never needed authentication at all.

## Origin

This started inside [glyphcss](https://github.com/apresmoi/glyphcss) as "print a
3D ASCII render onto a sticker", which is still the reference use case. The
printer turned out to be a general-purpose 1-bit thermal target, so it lives on
its own. Nothing here depends on glyphcss — it takes bitmaps.

## Credits

[`merlinschumacher/nelko-p21-print`](https://github.com/merlinschumacher/nelko-p21-print)
and `nelko-p21-capture` — prior work on a sibling Jieli printer that confirmed
the TSPL2 subset and the dead USB port.

## Docs

`AGENTS.md` — operator cheat sheet.
`RESEARCH.md` — the full lab notebook: every path tried, what worked, and what
was disproved.
