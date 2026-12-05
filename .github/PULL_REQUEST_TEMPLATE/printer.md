## New printer: <name>

**Sold as:** <brand and model names, where you bought it>
**Paper:** <width, label size or roll>
**Bluetooth:** <Classic SPP or BLE>

### Proof

<!-- One photo: the label inkless printed next to the one the phone app printed. -->

<!-- Optional: a short video of it printing. -->

```text
$ npx inkless check --printer <yours>
<paste output>

$ npx inkless print test/fixtures/labelnize/card.png --printer <yours>
<paste output>
```

### Checklist

- [ ] Captured job and its source image in `test/fixtures/<printer>/`, with no full snoop log
- [ ] A test rebuilds the captured job byte for byte
- [ ] A section in `RESEARCH.md` covers hello, framing, raster, done and settings
- [ ] `make check` passes
- [ ] The printer is in the README's supported printers table
