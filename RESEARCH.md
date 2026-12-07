# PM290 verified findings and provenance

This file preserves the results of the reverse-engineering work without the
chronological experiment log. The maintained native client uses Classic
Bluetooth SPP. Historical BLE findings remain here as protocol provenance;
they are not part of the native CLI.

## Hardware

- PM290 / Labelnize / TYPONOS thermal label printer.
- 203 dpi, treated by the firmware as 8 dots/mm.
- The printable raster is 384 dots (48 bytes) wide on 54 mm stock.
- USB CDC is a charging stub. It answered `ERROR0` to attempted printer
  commands.
- A phone GATT connection and a host connection cannot hold the printer at the
  same time.

## Verified Classic SPP path

The vendor app prints over RFCOMM channel 1 without RCSP authentication. Its
successful job stream is binary-safe and contains the complete TSPL job.

On current macOS, terminal-launched `IOBluetooth` attempts and
`/dev/cu.PM290` were unreliable. A LaunchServices-launched background app with
an `NSApplication` main run loop opens the RFCOMM channel successfully. This
matches the macOS 26 behavior documented by sonyxmctl:

- <https://github.com/jagvaandanzan/sonyxmctl#why-an-app-bundle-macos-26-notes>
- <https://github.com/jagvaandanzan/sonyxmctl/blob/main/patches/macos26-rfcomm.patch>

The maintained path performs this sequence. Since 2026-12-05 the helper app is
a byte pipe and steps 3 to 6 run in the shared Node/browser core
(`packages/inkless/src/core/session.js`):

1. Select exactly one paired device by name, or select the requested address.
2. Open the serial-port service's RFCOMM channel, normally channel 1.
3. Send `CONFIG?\r\n` and wait for a complete 19-byte `CONFIG ` response.
4. Arm completion parsing before writing the job.
5. Write every byte in 512-byte chunks, each capped by `min(1024, negotiated
   MTU)` in the helper, with 3 ms between chunks. The tested channel reported a
   666-byte MTU.
6. Report success only after all bytes were accepted and a new standalone
   `63 00` completion arrived.

Nothing is retried. The helper exits when the CLI's socket closes or the CLI
process dies, which releases the printer.

The Node path was physically verified on 2026-12-05: a PM290 label printed
correctly and confirmed completion, and the PM290 answered `CONFIG` from Linux
(BlueZ through Python's RFCOMM socket) on the LeDeluge box.

The operator physically verified the packaged native path on 2026-09-10. A
reference card printed through the CLI matched the phone output and was
described as perfect. The connection-only `spp` command also returned a valid
CONFIG response without printing.

## Exact TSPL job

Rasters use `1 = black`. TSPL uses `0 = burn`, so the maintained encoder
inverts the raster exactly once.

```text
SIZE 54.0 mm,<height dots / 8> mm\r\n
DIRECTION 0,0\r\n
DENSITY 10\r\n
CLS\r\n
PRINT 1\r\n
BITMAP 0,0,48,<height>,1,<inverted bitmap>ALLEND\r\n\r\n
```

The details below came directly from successful app captures:

- `PRINT 1` precedes `BITMAP`; a trailing `PRINT` produces a second copy.
- `SIZE` height equals bitmap height divided by eight exactly. A taller page
  can replay buffered image data.
- There is no `GAP` command and no separator between bitmap data and `ALLEND`.
- Integer heights retain `.0`; eighth-millimeter fractions are formatted
  exactly and without locale dependence.

## Captured references

`test/fixtures/labelnize/` contains two successful vendor-app SPP jobs: a
104-row card and a 136-row edge ruler. Each fixture includes the complete job,
the decoded final 1-bit raster, a PNG of that raster, dimensions, bounds, and
SHA-256 fingerprints. The fixtures contain project diagnostic art only, with
no device address or unrelated capture traffic.

The former Swift CLI and the JavaScript core both reproduced both complete jobs
byte for byte; the JavaScript core is now the only implementation. These
fixtures cover the final raster and wire encoding; they do not claim parity
with the vendor app's photo editor, scaling, or dithering. Expected jobs must
only be replaced from a newly captured, physically verified successful print.

## HP6-C

A second printer, reverse-engineered on 2026-09-17 from the vendor app
`com.labelprinter.app` 3.27.1 (a "YK" printer SDK whose commands are built in
`libykDataPacket.so`, so the APK gave the model and settings but not the
bytes). The protocol came from an Android HCI snoop log of two successful app
prints, extracted through L2CAP and RFCOMM reassembly.

- Classic SPP, RFCOMM channel 1, no authentication. Negotiated MTU 255.
- Framing, job order and raster geometry are in `AGENTS.md`.
- The app's three density levels map to 5 / 9 / 13 (`DENSITY_5_9_13` in the
  APK); speed is a fixed 25 for this model.
- Replies: `f2` serial number (`HP6-CWBU2510100825` on the tested unit), `f1`
  firmware, and an `ff` status every 5 seconds carrying the printing bit,
  battery and paper state.
- `02 0b 00` and `03 .. 20 03` are copied from the capture; their fields are
  not understood. The printer accepts a zero checksum field in our frames.

Operator-verified on 2026-09-17 with scratch tools: a replayed app job printed
a label identical to the phone's, then jobs built from scratch printed a ruler,
a glyphcss sphere, cube and duck. Label length was measured against printed
1 mm ticks: 288 rows fills a 36 mm label, 320 rows runs off its end.

macOS needs the baseband connection opened before RFCOMM; otherwise the
channel open fails (`0xe00002bc`) and the SDP query hangs. The printer drops
its link key whenever the phone app re-pairs.

**Fixture gap.** The capture itself was lost with a cleared scratch directory
before it reached the tree, so there is no byte-for-byte vendor-parity test for
this printer yet. `test/fixtures/hp6c` holds jobs exported by the
hardware-verified Swift CLI from `card.png`, and the JavaScript port matches them
byte for byte. Replace that with a fresh capture of a physically verified app
print.

## Verified BLE path (CoreBluetooth, macOS / iOS)

Verified on 2026-12-06 against both printers over macOS CoreBluetooth
(`packages/inkless/native/apple/InklessBLEPipe.{h,m}`, exposed in the CLI via
`--ble`). Both printers accept the exact same job bytes, handshakes, and
completion rules as Classic SPP, with **no Jieli RCSP authentication** and
**no NUL scrubbing**.

| Field | PM290 | HP6-C |
|---|---|---|
| Advertised name | `PM290` | `HP6-C` |
| Advertised services | `AF30` | none |
| Manufacturer data | `82a73502f3e2` (6-byte Classic MAC) | `00000302f95ed323` (`00 00` + 6-byte MAC) |
| Print service | `FF00` | `FF00` |
| Write characteristic | `FF02` (`writeNR` only; `FF04` also answers `CONFIG?`) | `FF02` (`write`, `writeNR`) |
| Reply notify | `FF01` (`CONFIG`, `f0 00 ...`, `63 00`) | `FF01` (`64 f2 ...`, `64 ff ...`) |
| Flow-control notify | `FF03` (`01 07` then `02 7f 00`, one-shot; no per-packet refills) | `FF03` (`01 07`, `02 c0 00`, plus `01 01` per-packet refills) |
| Reported chunk limit (`02 lo hi`) | 127 bytes (`0x007f`) | 192 bytes (`0x00c0`) |
| CoreBluetooth `maxWriteWithoutResponse` | 500 bytes | 237 bytes (20 at connect, 237 after discovery) |
| Write type & pacing | `writeWithoutResponse`, <= 127 B, 12 ms pace | `writeWithoutResponse`, <= 192 B, 12 ms pace |

Key findings that resolved the historical BLE issues:

- **No RCSP auth needed on `FF02`.** Both printers answer their SPP handshake
  (`CONFIG?` on PM290, `64 12 01 ... 9b` on HP6-C) on `FF02`/`FF01` immediately
  after subscribing to `FF01` and `FF03`. Never send RCSP opcode 11 on `AE01`.
- **Root cause of the old horizontal wrap and truncation.** PM290's `FF03`
  announces a 127-byte firmware packet limit (`02 7f 00`) and takes ~0.7 to 1.0 s
  after notification subscribe to warm up. The discarded BLE experiments sent
  160-byte headers, used `GAP 0 mm,0 mm` / `\r\nALLEND\r\n` instead of the
  captured SPP framing, and scrubbed `00/0A/0D/1A` bytes after misattributing
  unpaced buffer overflow to C-string truncation. Sending the exact SPP job in
  <= 127-byte chunks paced at 12 ms (without gating on `FF03` credit refills,
  which PM290 does not emit) delivers all bytes cleanly and returns `f0 00 ...`
  followed by `63 00`.
- **HP6-C vs PM290 `FF03` difference.** HP6-C emits `01 01` credit refills on
  `FF03` as packets drain (~5 ms/packet), whereas PM290 emits `01 07` and
  `02 7f 00` only once and never refills `FF03`. Gating on `FF03` credits stalls
  PM290 after 7 packets (889 bytes, producing a partial ~2 mm stripe); pacing
  every BLE write at 12 ms while clamping to `min(announcedChunk, mtuNR)` and
  checking `canSendWriteWithoutResponse` works reliably on both printers.

## Historical BLE findings

The printer advertised service `AF30`. The relevant discovered GATT layout
was:

| Service | Characteristics | Observed role |
|---|---|---|
| `AE00` | `AE01` write, `AE02` notify | Jieli RCSP authentication/control |
| `FF00` | `FF02` write | TSPL pipe after authentication |
| `AE3A` | `AE3B` write, `AE3C` notify | Probed data path; not the TSPL UART |

Authentication was per BLE connection. The vendor challenge operation was
identified as Bluetooth SAFER+ `E1(K, RAND, BD_ADDR) -> SRES || ACO`; the
earlier vendor-binary emulator and native BLE client were investigation tools,
not dependencies of the verified SPP path.

FF02 behaved like a C-string/text pipe. Bytes `00`, `0A`, `0D`, and `1A` could
truncate raster data, so the experimental client rewrote them after polarity
inversion. Measured damage was content-dependent: 424 of 17,280 bytes for a
dithered photo (about 1.5% of ink) and 1,540 bytes for a solid-fill chart
(about 8%). Fast unpaced writes produced first-packet-only ink; the best BLE
experiment used 48-byte rows paced by about 8 ms.

BLE still wrapped images horizontally and added a stray line even when sent
the exact job captured from the successful phone print. Replaying already
padded app artwork ruled out a simple margin workaround. The likely failure
was command/header bytes entering raster interpretation, but its precise cause
was never established. No geometry workaround was adopted.

Commands tried on the wrong characteristics included MXW01, Cat/Niimbot,
Pocket, raw TSPL, ESC/POS, and RCSP-wrapped data. AE01 consistently behaved as
RCSP control rather than the print UART. RCSP switch-device opcode 11 could
stop BLE advertising until a power cycle and must not be sent.

## Superseded paths

- `/dev/cu.PM290` could open without establishing a usable printer link.
- Adding UART XON/XOFF was not supported by the captured SPP traffic; RFCOMM
  credit flow is the relevant transport mechanism.
- Direct terminal `IOBluetooth` launches failed because the required app/run
  loop context was absent, not because macOS lacks SPP.
- BLE NUL rewriting preserved stream length but could not make the transport
  binary-safe or fix horizontal wrapping.

The discarded experiment implementations remain recoverable from git history.
The maintained code and fixture tests now encode the verified behavior above.

## JADENS JD-166 (PeriPage A40 / PD-A4 family, 2026-12-07)

Hardware verified on a real JADENS JD-166 portable A4 thermal printer (firmware
`V2.0.2`, serial `D4352B382601061`, solid yellow = power on, blinking
yellow/green = charging).

### Transports

- **BLE (verified, default on macOS):** advertises `JD-166_77E0_BLE` with
  manufacturer data `00002119850077e0` (2 zero bytes + 6-byte BLE MAC
  `21:19:85:00:77:e0`). Exposes both ISSC Transparent UART
  (`49535343-FE7D-4AE5-8FA9-9FAFD205E455`) and the exact `FF00` service
  (`FF02` write/writeNR, `FF01` notify, `FF03` flow-control notify reporting
  185-byte chunks) already supported by `InklessBLEPipe` with zero OS pairing.
- **Classic Bluetooth SPP:** `98:52:11:00:77:e0` (`JD-166_77E0`), SDP service
  `SPP slave` (`0x1101`) on RFCOMM channel 1.
- **USB Printer Class:** VID `0x353D`, PID `0x127D`, interface 0
  (`class=07 sub=01 proto=02`), bulk OUT `0x01` (64 B), bulk IN `0x81` (64 B),
  IEEE 1284 ID `MFG:JADENS ;CMD:XPP,XL;MDL:JD-166;CLS:PRINTER;DES:JD-166;`.
  Answers the exact same PeriPage `10 FF ...` commands directly over USB bulk.

### Protocol and hardware measurements

Confirmed by both disassembling `CPrinterPeriPage` in Jadens's official CUPS
filter (`JD-166.ppd`, `cupsModelNumber: 24`, `Personality: "peripage"`) and
live BLE prints on real A4 paper:

- **Queries:** `10 ff 70` returns pipe-delimited device info
  (`JD-166_77E0|98:52:11:00:77:E0|21:19:85:00:77:E0|V2.0.2|D4352B382601061|100|20`);
  `10 ff 20 f0` returns model (`JD-166`), `10 ff 20 f1` firmware (`V2.0.2`),
  `10 ff 20 f2` serial, `10 ff 30 12` 12-byte Classic+BLE MACs, `10 ff 50 f1`
  2-byte battery (`[state, percent]`), and `10 ff 40` 1-byte status (`00` ok).
- **Geometry and polarity:** 208 bytes/row = 1664 dots = 208 mm at 203 dpi
  (8 dots/mm), MSB-first, **1 = burn** (black). Measured on 210 mm A4 paper:
  exact 1 mm blank margin on each side.
- **Job sequence:** `10 ff fe 01` (start), `10 ff 10 03 <media>` (`00` fold/black-mark,
  `01` continuous roll/cut sheet, `02` gap, `03` perforated), `1b 40 00`
  (ESC @ 0), `10 ff 10 00 <density>` (`0..4`, default 2, acks `4f 4b` `OK`),
  `1b 61 01` (center align), compressed raster block
  `1f 00 <w_u16be> <h_u16be> <len_u32be> <raw DEFLATE + big-endian Adler-32>`,
  optional `1b 4a <dots>` feed, `10 50` (cut line on roll) or `1d 0c` (form feed
  on fold/perforated/gap), and `10 ff fe 45` (end job).
- **Compression window (`windowBits = 10`):** Jadens's driver calls
  `deflateInit2_(..., windowBits=10)` and strips the 2-byte zlib header. Keeping
  LZ77 back-reference distances <= 1024 bytes ensures the printer MCU's inflate
  ring buffer never overflows. Core implements this in pure browser-safe JS
  (`deflateWindow10`).
- **Live BLE reply timeline:** `+36 ms` `4f 4b` (`OK` for density), `+155 ms`
  `fb 00` (printing started), `+2.1 s` `aa` (end-of-job completion), `+5.2 s`
  `fb 02` (motor/head idle, ~3.1 s after `aa`). Settle delay between pages is
  set to 3500 ms.
