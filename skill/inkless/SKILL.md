---
name: inkless
description: Prepare and print images or text on a PM290 / Labelnize / TYPONOS thermal sticker printer or an HP6-C label maker using the macOS Classic Bluetooth SPP CLI. Use for requested physical labels, stickers, or glyphcss renders.
---

# Print a sticker

Output is one bit per dot: 384 dots wide on the PM290, or a fixed 288 x 96 dot
(36 x 12 mm) landscape label on the HP6-C. Printing consumes physical stock;
print within the user's authorization and do not retry failed jobs automatically.

## Prepare and print

The printer must be on, paired in Mac Bluetooth settings, and free of any
phone app's connection. The build needs Apple's command-line developer tools.
Allow the background helper's Bluetooth permission when prompted; rebuilding
its signature can prompt again.

From the repository root, replace the sample fixture with the intended image:

```sh
make
./inkless print test/fixtures/labelnize/card.png --dry
./inkless spp
./inkless print test/fixtures/labelnize/card.png
```

Inspect `/tmp/inkless/last.pbm` after the dry run and before the physical print.
`INKLESS_PBM_OUTPUT` overrides the preview destination. A failed preview/export
write fails the command before it connects.

## Inputs and options

- `print <image|text file|->` accepts image files, text files, or stdin.
- `--dry` rasterizes without connecting or printing.
- `--export-job <path>` saves the complete binary SPP job without connecting.
- `--dark` / `--light` selects density 15 / 6; default 10.
- `--invert` reverses black and white.
- `--width <dots>` changes raster width, padded to a byte boundary, up to 384.
- `--name <text>` / `--address <MAC>` selects a paired printer.
- `--printer hp6` targets the HP6-C: artwork is fitted to the label and turned a
  quarter turn, `--width` is rejected, and density levels are 5 / 9 / 13.
  Select it by `--address`; it forgets its link key whenever the phone app
  re-pairs, and macOS re-pairs it on connect.

Images use Floyd–Steinberg dithering. High-contrast line art, silhouettes, and
bold type work well. Render glyphcss or WordArt to a bitmap before sending;
the CLI has no dependency on either editor.

## Transport

Use the maintained Classic SPP sender. BLE experiments caused horizontal
wrapping and were removed. SPP is binary-safe and requires no vendor auth.

The native helper verifies the printer answered first — `CONFIG` on the PM290,
the serial-number reply on the HP6-C — sends every job byte in paced MTU-capped
writes, and waits for completion: a fresh standalone `6300`, or an HP6-C status
frame reporting printing followed by one reporting idle. It never retries
or switches transport automatically. A failed print may have consumed stock;
inspect the label before considering another attempt.

`make check` and `make check-parity` verify the implementation offline. They
must not print. Byte equality and completion do not replace visual inspection
of new physical artwork.
