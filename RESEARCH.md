# PM290 reverse-engineering log

Local CLI lives in `./printer` (gitignored via `.git/info/exclude`). This note is the lab book: what the hardware is, every path we tried, what actually moved paper and ink, the phone/Labelnize evidence, and what is still unproven.

Last confirmed: BLE TSPL on FF02 can burn a 1-bit image (black marks, white paper) after invert + NUL sanitise + paced writes. Quality is worse than Labelnize — **dropout vs tone was never separated, and the calibration sticker was never read back.** Classic SPP (`/dev/cu.PM290`) answered `CONFIG?` once, then wedged. Phone HCI snoop exists; a second labelled capture was never pulled.

The next cheap observation that collapses most of the remaining theories is still: printer on, paper in, phone off, `./pm290 calibrate --dark --ble`, then look at the solid square.

---

## Hardware

- **Product:** TYPONOS / Labelnize PM290 mini Bluetooth thermal sticker printer.
- **Paper:** 54 mm roll (user: “with Roll Paper”). Printable width **48 mm = 384 dots @ 203 dpi** (48 bytes/row). Labelnize jobs used `SIZE 54.0 mm,45.0 mm` with `BITMAP …,48,360,1,…` (360 dots = 45 mm) and **no `GAP`**. Whether the roll is continuous or die-cut stickers with an RFID-described gap was **never checked**. `GAP 0 mm,0 mm` is in our BLE job; TSPL `GAP` is often NVRAM-sticky (see Q9).
- **SoC:** Jieli (AC69-class), dual-mode BLE + classic. USB CDC is a dummy.
- **Official app:** Labelnize (`com.labelnize.printer`), Android/iOS. No Mac app that speaks BLE.
- **Addresses (this unit):**
  - EDR / classic: `82:A7:35:02:F3:E2`
  - BLE: `82:A7:35:4A:27:E2`
  - `bleOnly=false`, RCSP protocol `V_2.0`
  - RFID `paperCode` seen in GET_TARGET_INFO: `0122030003000012150A0F36`
- **Phone used for capture:** Samsung SM-S918B (S23 Ultra).

USB: `VID 0x4C4A PID 0x4155` → `/dev/cu.usbmodem2101`. Every ESC/POS / TSPL / CPCL write returned `ERROR0`. Dead end.

Classic pairing: **not** needed in macOS System Settings for BLE. Classic SPP pairing happened via Labelnize on the phone; after that, macOS showed `/dev/cu.PM290` and `/dev/tty.PM290`.

Do **not** send RCSP opcode 11 (`switch-device`, way=1). It parks the printer classic-only and BLE advertising dies until a power cycle.

---

## Layout

```
printer/
  AGENTS.md           short operator notes
  RESEARCH.md         this file
  Makefile            Swift CLI → .build/Pm290Print.app
  pm290               wrapper, sets PM290_HOME
  Sources/            BLE, TSPL, raster, IOBluetooth SPP
  jieli_encrypt.py    Unicorn emu of libjl_ota_auth.so
  libjl_ota_auth.so   pulled from the APK
  serial_send.py      pyserial writer for /dev/cu.PM290
```

Scratch (not in the tree): `/tmp/pm290/` — APK, dex, `libjl_ota_auth`, Android bugreports, `snoop2/btsnoop_hci.log`, extracted `spp_tx.bin` / `spp_rx.bin`, last PBM.

CLI (current):

```
./pm290 scan | dump | probe | auth | tspl | calibrate | print <file|-> | selftest
./pm290 print … --ble     # skip serial, use FF02
./pm290 print … --dry     # raster + /tmp/pm290/last.pbm only
./pm290 print … --dark    # TSPL DENSITY 15 (default 10)
```

`print` tries `/dev/cu.PM290` first (raw bitmap, no invert). If `CONFIG?` does not come back, it falls back to BLE.

---

## Chronology (what we actually did)

### 1. USB

Opened the CDC serial device, sent ESC/POS, TSPL, CPCL. Always `ERROR0`. Same as Nelko P21 / other Jieli label printers: USB is a charging stub, not a print UART.

### 2. BLE scan / GATT

CoreBluetooth scan (do not pair in System Settings). Advertised service **AF30**. After connect, relevant services:

| Service | Char | Props | Role |
|---|---|---|---|
| AE00 | AE01 | writeNR | RcspAuth, then RCSP (`FE DC BA … EF`) |
| AE00 | AE02 | notify | Auth / RCSP replies |
| AE3A | AE3B / AE3C | writeNR / notify | Data path we poked; not the print UART |
| FF00 | FF02 | writeNR | **TSPL query + print pipe after auth** |
| FF00 | FF01 | notify | Status / `CONFIG` / bitmap ACK `f0 00 xx xx` / `63 00` |
| FF00 | FF03 | notify | Present |
| FF00 | FF04 | writeNR | Poked; unused for print |
| FF00 | FF05 | indicate | Present |
| FF00 | FF10 | read+write | Present |

Hung `Pm290Print` processes leave the printer not advertising. Kill the CLI before the next scan. USB CDC up also kills BLE ads — unplug USB.

### 3. Wrong print protocols on AE01

Tried MXW01 (`22 21 …`), Cat/Niimbot `51 78`, Pocket `10 FF F1`, raw TSPL, ESC/POS on AE01. After auth, AE01 is **RCSP only**. Raw TSPL there → `02 7f 00` (unknown). Paper never moved.

CRC: table CRC8, not XOR. Auth mixed FF01 `BATTERY` into the AE02 waiter until we subscribed AE02 only during auth, then `subscribeAll`.

### 4. Jieli RcspAuth (this is load-bearing)

On AE01:

1. Optional reset `FE DC BA C0 06 00 02 00 01 EF`
2. Host `00` + 16 random
3. Device `01` + 16
4. Host `02 "pass"` (`02 70 61 73 73`)
5. Device `00` + 16 challenge
6. Host `01` + 16 from native `libjl_ota_auth.so` `function_E1test` (not AES)
7. Success: device `02 70 61 73 73`

AES-ECB guesses failed. Ghidra was not required: Unicorn on `libjl_ota_auth.so` (`jieli_encrypt.py`) is enough. Python must be `-u` with stdin `/dev/null` or the Process/Pipe deadlocks.

Auth is per BLE connection. Probe overwrote `.state.json` once; do not let probe clobber a known printer UUID.

### 5. RCSP after unlock

`GET_TARGET_INFO` (opcode 3) → protocol, EDR/BLE MACs, `bleOnly`, paperCode.

Wrapping TSPL in RCSP opcodes 1 / 240 / 255 did not print.

`SET_MTU` was sent experimentally; not required for FF02.

**Opcode 11 switch-device (way=1)** = “use classic SPP”. Firmware then **stops BLE advertising**. We hit this. Power-cycle to recover. Do not send unless you mean to abandon BLE.

### 6. FF02 is a TSPL UART (queries)

After auth + notify subscribe:

| Host | FF01 |
|---|---|
| `ESC ! ?` (`1B 21 3F 0D 0A`) | `00` (ready) |
| `CONFIG?` | `CONFIG \x00\xcb\x00\x00\x01\x00\x00\x06\x02\x00\r\n` → TSPL2, 203 dpi (`0xCB`) |
| `BATTERY?` | `BATTERY` + BCD percent + charging |
| `ESC ! o` | RFID / unpause (`ESC!o` in TSPL) |

So print queries work on BLE. Labelnize’s **job** is still classic SPP.

### 7. Phone / Labelnize capture

Goal: not APK-only — capture a real print.

- Sideloaded Labelnize APK (`/tmp/pm290/labelnize.apk`).
- `adb shell settings put … bluetooth_hci_log` is **not enough** on this Samsung. Developer Options → **Bluetooth HCI snoop log = FULL**, then cycle Bluetooth.
- First bugreport had no snoop file. Second bugreport: `/tmp/pm290/snoop2/br/FS/data/log/bt/btsnoop_hci.log`.
- Phone holding the GATT connection blocks Mac connect — disconnect Labelnize before `./pm290`.
- Mac Labelnize does not speak BLE.

Extracted SPP TX (`spp_tx.bin`, 17660 B) / RX (`spp_rx.bin`). HCI has RFCOMM framing (`JL_SPP` in RX). Inside the UIH payloads, the print job is:

```
SIZE 54.0 mm,45.0 mm
DIRECTION 0,0
DENSITY 10
CLS
PRINT 1
BITMAP 0,0,48,360,1,<384×360 1-bit, MSB first>
ALLEND
```

No `GAP`, no `TEXT`. **`PRINT 1` before `BITMAP`.** Bitmap is a real image, lots of `0xFF` (black in Labelnize’s convention) **and** `0x00`. App-side XON/XOFF constants `D9 0E 11` / `D9 0E 13` (not seen as those three bytes on the wire in the extract).

ATT during that print was tiny (enable notifies, not the job). **Labelnize prints on RFCOMM SPP, not FF02.**

Closest public RE: [merlinschumacher/nelko-p21-print](https://github.com/merlinschumacher/nelko-p21-print) — same Jieli family, USB `ERROR0`, TSPL2, RFID, **SPP not BLE**. Their Python builds `BITMAP` then `PRINT` (opposite of Labelnize’s stream). Also [nelko-p21-capture](https://github.com/merlinschumacher/nelko-p21-capture). No published PM290 hack.

### 8. First BLE BITMAP (the “noise, no ink” era)

Replayed the Labelnize job on FF02.

- 16-row / 80-dot black bar: motor noise, paper moved ~unnoticeably (~2 mm).
- 360-dot half-`0xFF` bar: user said it printed (large black region). ACK `f0 00 43 82` = `48*360+2`.
- Pattern: FF01 `f0 00` + big-endian `(row_bytes + 2)` after a BITMAP. Later `63 00` looks like print-complete.

Then we fed **real images** (mostly white = `0x00`) and only a **dark strip** printed.

### 9. Why only a strip (several stacked bugs)

**C-string on FF02.** A `0x00` in the bitmap ends the payload. All-`0xFF` test bars print; any white byte stops the job. Labelnize can send NULs because SPP is length-framed. BLE rewrite: after invert, map `00→01`, `0A→0B`, `0D→0E`, `1A→1B`.

**AppKit `NSImage.lockFocus` off the main thread** produced an empty raster for the ASCII cube. First cube job was white. Fixed by Core Text into a `CGBitmapContext` (cell grid, dilate).

**`PRINT` after `BITMAP`.** On this firmware `BITMAP` already starts the head; a trailing `PRINT 1` draws a **second copy** (cube + half a cube). Labelnize is one-shot: `PRINT 1` then `BITMAP` then `ALLEND`.

**`SIZE` taller than the bitmap.** We forced `max(45 mm, height/8)`. Extra millimetres **replayed the buffer** (again: second half-cube). Size must be **exactly** `height/8` mm. `GAP 0 mm,0 mm` so gap-seek does not walk a second label.

**No flow control on FF02 writeNR.** Dumping 15 kB in 500-byte MTU chunks overflowed a tiny UART buffer → only the first ~8 rows burned (the “black band”). Fix: 48-byte (one row) writes, ~8 ms apart. `canSendWriteWithoutResponse` only protects the Mac BLE stack, not the printer.

**Bit polarity on FF02 is opposite Labelnize/SPP.** After we had a full page: cube was white, background black. Head **burns 0-bits, skips 1-bits**. Invert the 1=black raster before send. (SPP/Labelnize capture is 1=black / `0xFF` in dark regions — do not invert on `/dev/cu.PM290`.)

**ASCII-through-font is not 384-dot art.** `glyphcss` cube → Menlo cells (~16×32) → 1-bit. Looks chunky vs Labelnize’s native 384×360 bitmap. Calibration card (`./pm290 calibrate`) is 1:1 dots.

### 10. Classic SPP on the Mac

`IOBluetooth` `openRFCOMM` → `kIOReturnError` (-536870212) even when paired. `isConnected()` lied. Opening classic while BLE is up often times out.

After phone pairing, **`/dev/cu.PM290` exists**. One pyserial session at 115200 8N1:

- `CONFIG?` → same TSPL2/203 dpi blob as FF01 (and the reply contains `0x00` — serial is binary-safe).
- A 15 kB job write then **silence**. Later `CONFIG?` empty. ACL still showed RSSI. Likely XOFF without software flow, or RFCOMM wedged by a burst, or BLE/SPP fight.

`serial_send.py` now enables `xonxoff`, sends XON + `ESC!o`, requires a `CONFIG` reply, writes 128 B / 8 ms. If CONFIG fails, CLI falls back to BLE. **A successful SPP image print from this Mac has not been confirmed.**

---

## Working BLE job (what to send)

```
SIZE 54.0 mm,<height/8> mm
GAP 0 mm,0 mm
DIRECTION 0,0
DENSITY 10          (15 if --dark)
CLS
PRINT 1
BITMAP 0,0,48,<height>,1,<payload>
ALLEND
```

Payload (BLE only): invert bits, then scrub `00/0A/0D/1A`. MSB-first packing (`0x80 >> (x%8)` in our 1=black buffer, then invert).

Host: RcspAuth on AE01, subscribe notifies, `ESC!?` / `CONFIG?` on FF02, write header, pace bitmap 48 B / 8 ms, write `\r\nALLEND\r\n`. Expect `f0 00 <len+2>` then `63 00`.

---

## Raster notes

- `fromText`: Core Text per cell, Menlo, dilate r=2, threshold (no Floyd–Steinberg — AA + dither looked like noise).
- `fromImage`: Floyd–Steinberg, for PNGs.
- `calibration()`: 384×240 native chart — 1/2/4/8 px rules, 8 px checker, solid + hollow squares, diagonal, 1 px ticks.
- `--dry` writes `/tmp/pm290/last.pbm`.

How to read a calibration sticker (**predicted — no readout recorded**, see Q1):

| What you see | Cause |
|---|---|
| 1 px lines crisp | Head is fine; cube quality was ASCII |
| Solid square with vertical white stripes every 8 px | `0x00→0x01` after invert (one skip-bit per black byte) |
| Chunky / sheared / wrapped | Row alignment, width, or leftover `PRINT`/`SIZE` tiling |
| Faint / grey / weak black, geometry intact | DENSITY / pace / heat, not encoding |

Last cube that “worked” was still the ASCII path + BLE sanitise — expected to look worse than the phone. That comparison mixed two different outputs (Q10).

---

## Open diagnosis (ten questions)

Cheap to answer, expensive to guess. Status below is from the log, the snoop files, and what the user actually said — not from a second look at paper.

### The diagnosis gap

**1. Was `./pm290 calibrate` over BLE printed and looked at?**

**Sent, not read.** `./pm290 calibrate --dark --ble` completed (384×240, ACK `f0002d02` = `48*240+2`, then `6300`). The read-out table above was written as a prediction. The user never reported stripes vs blur vs shear vs faint. The “NUL scrub is the ceiling” theory **requires** vertical white lines every 8 px, byte-aligned, **only inside solid black**. Until someone looks at that square, the theory is unconfirmed.

**2. “Worse than Labelnize” — dropout or tone?**

**Unseparated.** User: cube “worked” after invert, but “the resolution is shit compared to what I had printed with the phone.” No mention of stripes, gaps, grey, or weak burn. Those point at opposite fixes (encoding vs `DENSITY`/pacing). The cube was also ASCII-through-Menlo (Q10), so “shit resolution” is allowed even if the head is perfect.

### The FF02 encoding escape hatch

**3. Does a second `BITMAP` in the same job composite (OR) or fire the head again?**

**Inferred, not A/B’d with two `BITMAP`s.** Evidence: `BITMAP` then a trailing `PRINT 1` produced **two copies** (cube + half a cube). So `BITMAP` already committed a visible page; `PRINT` was a second fire. A two-pass OR trick (mode 1, two complementary NUL-free patterns that OR to solid black) is **probably dead** — it would likely be two burns, not one composited buffer. What we did **not** try: two `BITMAP` commands, no extra `PRINT`, same `SIZE`, before `ALLEND`.

**4. `BITMAP` mode 2/3 (compressed) or hex/ASCII-encoded bitmap?**

**Never sent.** Every job used mode `1` (OR) and raw 1-bit. Mode 0 (overwrite) also untested. TSC compressed/hex forms: idea only.

### The SPP wedge

**5. Was BLE definitely disconnected during the 15 kB pyserial write?**

**No.** `CONFIG?` on `/dev/cu.PM290` succeeded in a standalone Python process; the next process dumped ~15 kB in **1024-byte** chunks (not even `serial_send.py`’s 128 B). We did not `cancelPeripheralConnection` or verify GATT was down. Later in the same session BLE FF02 still answered `CONFIG?` while SPP `CONFIG?` stayed empty — so the wedge is SPP-side, but a dual-hold during the burst is not ruled out.

**6. Bare `0x11`/`0x13` from the printer, or `D9 0E`-prefixed frames?**

**Neither, in the capture we have.** `spp_tx.bin` / `spp_rx.bin`:

- `D9 0E 11` / `D9 0E 13` / `D9 0E`: **count 0**
- Bare `0x11`/`0x13` hits are HCI/L2CAP/RFCOMM header bytes (e.g. TX `@003c` is `ff 13 03 CONFIG?` — RFCOMM length, not XOFF)
- RX during the bitmap is a flood of `ff 01 01 5c` — RFCOMM **credit** UIH, plus `CONFIG` / `BATTERY` / a final `ef 05 63 00`

So Labelnize’s APK constants `D9 0E 11` / `D9 0E 13` did **not** appear on this SPP extract. Enabling pyserial `xonxoff=True` is probably the **wrong layer**. Real flow on classic is RFCOMM credits. UART XON/XOFF as the print-pipe protocol is **not supported by this dump**.

**7. Does `CONFIG?` come back after a power cycle?**

**Untested.** After the wedge, SPP `CONFIG?` stayed empty for the rest of that session (hours, including later CLI fallbacks). BLE survived without a reboot. Recoverable-by-reboot vs sticky: unknown. We never power-cycled specifically to retest `/dev/cu.PM290`.

**8. SPP at BLE’s pace (48 B / 8 ms)?**

**Never.** The write that died used 1024 B bursts. `serial_send.py` (unproven on a live `CONFIG`) uses 128 B / 8 ms. 48 B / 8 ms on SPP: not tried.

### Scope / physical

**9. Continuous roll or die-cut labels?**

**Unknown.** User called it a sticker printer “with Roll Paper.” RFID `paperCode` is present; Labelnize omitted `GAP` (size from tag). Die-cut-on-a-roll is the usual cheap-label shape. Our BLE job sends `GAP 0 mm,0 mm`. On most TSPL firmware **`GAP` persists in NVRAM**, so we may have changed what Labelnize does on the next phone print. Not verified. Do not treat `GAP 0` as free.

**10. ASCII art on a sticker, or a 384-dot silhouette?**

**Two problems, one word (“quality”) in the rest of this log.**

| Intent | Source of truth | “Chunky” |
|---|---|---|
| glyphcss ASCII on paper | `compile` → Menlo cells → 1-bit | **the medium** (16×32 cells). Calibrate-card sharpness does not apply. |
| Phone-like 384-dot picture | native 1-bit at 384×N | ASCII/font path is a **detour**. Real work is a 1-bit rasteriser + SPP (or a NUL-free BLE encoding). |

What we actually did: user asked to print a **cube via `@glyphcss/compile`**, then compared the result to **Labelnize**. That is ASCII-as-content judged against a bitmap app. Fixing BLE stripes will not make Menlo look like Labelnize. Fixing the font path will not help if the NUL scrub is also ruining solids.

Default `./pm290 print` of compile output is path A. `./pm290 calibrate` / PNG `print` is path B.

### What to do next (one sticker)

Printer on, paper in, phone disconnected:

```
./pm290 calibrate --dark --ble
```

Look **only** at the solid square:

- 8 px white verticals in the black → NUL scrub is the BLE ceiling; two-pass OR is likely dead (Q3); SPP or a non-NUL encoding is the quality path for bitmaps
- Square is solid but grey/weak → encoding is fine enough; raise `DENSITY` / slow the pace / check heat
- Square is solid and dark, 1 px rules are crisp → cube “shit” was ASCII (Q10). Stop treating it as a transport bug

---

## Gotchas (short)

- USB `ERROR0` is normal. Do not debug CDC.
- Opcode 11 kills BLE ads.
- Phone GATT and Mac GATT cannot share the printer.
- Auth is not AES; emulate `libjl_ota_auth.so`.
- AE01 ≠ print UART. FF02 is, after auth, and it is a **text** pipe.
- `0x00` / `0x0A` / `0x0D` / `0x1A` in BLE bitmap = truncated job.
- FF02: 0 burns, 1 skips. SPP/Labelnize: 1 is black.
- `PRINT` then `BITMAP` once. Not both orders.
- `SIZE` height = bitmap dots / 8. No 45 mm floor.
- Fast BLE writeNR = first-packet-only ink.
- `GAP` may stick in NVRAM (Q9). Calibration sticker was sent; result was never written down (Q1).
- `NSImage.lockFocus` off main = blank page.
- `max(45 mm, …)` and extra `PRINT` = two copies / wrap.
- Samsung HCI snoop needs Developer Options = **FULL**, then BT cycle, then bugreport. `settings put` lies.
- `/dev/cu.PM290` can open and still be dead; probe `CONFIG?`.
- Do not leave `Pm290Print` running.

---

## Not explored / next

See **Open diagnosis** for the ten questions. Remaining work after a calibration readout:

**Quality**

- Same Labelnize bitmap from `spp_tx.bin` over BLE (invert+scrub) vs SPP (raw).
- If Q3 is wrong and `BITMAP` buffers: two-pass OR (NUL-free complements, mode 1) — only worth it if two `BITMAP`s do **not** fire twice.
- Mode 0 / 2 / 3, hex `DOWNLOAD`, 7-bit packing: untested.
- 1-bit glyphcss at 384 px (path B). ASCII `print -` is path A and already wired.

**SPP**

- Power-cycle, BLE down, `CONFIG?` (Q7). Then 48 B / 8 ms (Q8), not 1024 B bursts.
- Do not lean on UART XON (Q6); match RFCOMM credits / 666-byte first frame from the snoop.
- Finish `IOBluetooth` RFCOMM with BLE down.

**Phone**

- Second HCI snoop of a **known** chart (solid square + 1 px grid), FULL snoop, BT cycle. Confirm ATT vs RFCOMM.

**Protocol leftovers**

- AE3B / FF04 as a binary-safe data char (poked, never proven).
- Whether FF02 can be switched out of “C string” mode (length prefix, RCSP wrap of TSPL).
- `SPEED`, `REFERENCE`, `OFFSET`, `SETCUTTER`, `BAR`, `SELFTEST` on this firmware (Nelko lists several; we barely used them).
- RFID / `ESC!o` as a gate (Labelnize polls it; we print without a full status parse).
- `DIRECTION 1,0` vs `0,0` if a sticker comes out mirrored.
- 432-dot (54 mm) vs 384-dot (48 mm) row width — Labelnize used 48; a 54-byte row was never tried.
- Bit-reverse within bytes (LSB-first). Wrap we saw was whole-image, not 8 px scramble, but not A/B tested.
- `charMode` / halfblock from glyphcss as a print source.

**Product**

- `print -` ← glyphcss ASCII is wired; 1-bit compile of a cube at 384 px is not.
- Static/interactive glyphcss export of a sticker (out of scope until SPP quality is nailed).

---

## References

- Labelnize Android APK + `libjl_ota_auth.so` (this tree + `/tmp/pm290`).
- Android HCI snoop: `/tmp/pm290/snoop2/br/FS/data/log/bt/btsnoop_hci.log`; extracted `spp_tx.bin` / `spp_rx.bin`.
- [merlinschumacher/nelko-p21-print](https://github.com/merlinschumacher/nelko-p21-print) — TSPL subset, SPP, USB ERROR0, `ESC!?` / `CONFIG?` / `BATTERY?` / `ESC!o`, BITMAP then PRINT.
- TSC TSPL2: `BITMAP x,y,width_bytes,height,mode,data` (mode 1 = OR). Width in **bytes**.
- Jieli RCSP / RcspAuth (AE01 `FE DC BA … EF`, opcode 3 target info, opcode 11 switch-device).

Operator cheat-sheet stays in `AGENTS.md`. Change that file when the working command changes; append this log when a hypothesis is killed or proven.
