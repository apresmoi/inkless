---
name: inkless
description: Preview and print images or text on Bluetooth thermal sticker and label printers (PM290 / Labelnize / TYPONOS, HP6-C) with the inkless CLI. Use when the user wants a physical sticker or label, or wants to see one before printing.
---

# Print a sticker or label

Printing uses real paper. Print only what the user asked for, show a preview first
when the design is new, and never retry a failed print on your own.

## Steps

1. Make the artwork: an image, a text file, or quoted text (`"line one\nline two"`).
2. Preview it and look at the result before printing:
   `npx inkless preview art.png --out /tmp/inkless/preview.png`
   The PNG is exactly what the printer burns, one pixel per dot. Show it to the user.
3. Check the printer answers (prints nothing): `npx inkless check`
4. Print: `npx inkless print art.png`. It returns only after the printer reports it
   finished.

## Printers

- **PM290** (default): 384 dots (48 mm) wide on a sticker roll, any length.
  `--size 48x30` makes a fixed 48 x 30 mm label; `--width <dots>` narrows it.
- **HP6-C** (`--printer hp6`): fixed 36 x 12 mm labels. Artwork is fitted and turned
  automatically. Select it with `--address <MAC>`; it forgets its pairing when its
  phone app connects. `npx inkless printers` lists paired addresses.

## Options

- `--style floyd|atkinson|ordered|threshold`: photos default to floyd, text to threshold.
  Atkinson gives crisper, lighter photos; threshold suits line art and type.
- `--level <0-255>`: the lightness cut-off. `--invert` swaps black and white.
- `--dark` / `--light`: burn harder or softer.
- `--export-job <file>`: save the printer bytes and send nothing.

## When it fails

- "no paired Bluetooth device matches": pair the printer in system settings, or pass
  `--address`.
- A timeout on the hello: the printer is off, asleep, or held by its phone app.
- A failed print may still have used paper. Tell the user and let them decide.

Bold, high-contrast art prints best. Thin gray lines vanish; 1 dot is 1/8 mm.
