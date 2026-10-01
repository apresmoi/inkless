# Successful app print references

These two jobs were captured from the installed Labelnize app over Classic
SPP on 2026-09-10. The operator confirmed both printed correctly. They contain
only diagnostic images made for this project; no APK code, device addresses,
or unrelated phone traffic is included.

- `*.job.bin`: exact complete outgoing app job, from `SIZE` through `ALLEND`.
- `*.raster.bin`: the captured final image expressed as MSB-first, 1=black
  rows, ready for our production encoder. It is not TSPL's inverted polarity.
- `*.png`: the same final image for testing the real image-input CLI path.
- `manifest.json`: dimensions, origin, bounds, and SHA-256 fingerprints.

`make check-parity` checks both native PNG-to-export and Swift/JavaScript
raster-to-job output against the captured bytes. Expected jobs must never be
regenerated from our implementation. Replacing them requires a new successful
app capture and documented physical confirmation.

This tests the final image and job encoding, not the app's photo editor,
scaling choices, or dithering. Default BLE output intentionally differs
because its sanitizer changes forbidden bitmap bytes. Byte parity with SPP
does not establish that the printer's BLE input interprets those bytes the
same way. Physical BLE wrapping remains a separate unresolved defect.
