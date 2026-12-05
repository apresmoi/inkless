# inkless

Print images, text, and glyphcss artwork on a PM290 / Labelnize / TYPONOS thermal sticker printer (**384 dots, 48 mm** on 54 mm stock) or on an HP6-C label maker (**36 x 12 mm** labels on 12 mm tape).

- **macOS CLI:** verified Classic Bluetooth SPP printing, matching successful phone reference labels.
- **Website:** image editing, glyphcss shapes, WordArt, composed 3D scenes, PNG export, and a Web Serial SPP transport. Browser hardware validation is still pending.
- **Protocol:** binary-safe TSPL, with captured app jobs checked byte for byte. No vendor app or proprietary authentication library is required.

## CLI

Pair PM290 in Mac Bluetooth settings, turn it on, and close the phone's printer app. Install Apple's command-line developer tools before building. Allow the background helper's Bluetooth permission when prompted; rebuilding its signature can prompt again.

```sh
git clone https://github.com/apresmoi/inkless.git
cd inkless
make
./inkless print test/fixtures/labelnize/card.png --dry
./inkless spp
./inkless print test/fixtures/labelnize/card.png
```

`print` accepts images, text files, and stdin (`-`). Use `--dry` for a PBM preview or `--export-job <path>` for the complete job; neither connects to the printer. Use `--dark` for density 15. Run `./inkless help` for all options.

### HP6-C

```sh
./inkless spp --printer hp6 --address 03:02:F9:5E:D3:23
./inkless print art.png --printer hp6
```

HP6-C speaks a framed binary protocol over the same Classic SPP transport, so only `--printer hp6` changes. Artwork is fitted to the 288 x 96 dot label and turned a quarter turn, which makes `--width` a PM290-only option. This printer drops its Bluetooth link key when the phone app re-pairs, so select it by `--address`; macOS re-pairs on connect.

## Website

```sh
git clone https://github.com/apresmoi/inkless.git
cd inkless/site
npm ci
npm run dev
```

Open the local URL with `/inkless/` appended. Load an image or render artwork, adjust the one-bit paper preview, then save a PNG or connect and print. Browser printing requires Web Serial with Bluetooth RFCOMM support, a paired printer, and HTTPS (localhost also works). Chrome's [Serial over Bluetooth documentation](https://developer.chrome.com/blog/serial-over-bluetooth) describes device support.

In **Scene** mode, combine shapes, WordArt, and local OBJ, GLB, glTF, or STL models under one camera. Select each object to change its position, rotation, and scale; text also supports extrusion profiles and warps. Include companion `.bin` files when importing glTF. Drag the paper to orbit and scroll to zoom.

The static site is configured for `https://apresmoi.github.io/inkless/`. The Pages workflow builds and validates the `/inkless/` artifact before uploading it. The deployment is configured locally; publishing remains a separate action. There is no server, account, or upload step in the print pipeline. Google font loading uses Fontsource's public CDN.

## Verification

```sh
git clone https://github.com/apresmoi/inkless.git
cd inkless
make check
cd site
npm ci
npm test
npm run check
npm run build
npm run check:pages
```

`make check` verifies the native helper, Swift transport lifecycle, raster output, and captured reference jobs without printing. `make check-parity` runs just the reference comparisons. Swift and JavaScript reproduce both captured jobs, including PNG-to-job export. This proves byte parity from the final one-bit image, not parity with the phone's editor or dithering.

For a running development server, `npm run check:dev -- <page-url>` checks the page's client islands and their JavaScript dependencies. Restart the dev server after reinstalling dependencies; stale optimizer URLs can leave the editor blank even when the page itself returns HTTP 200.

## Maintained protocol

Classic SPP needs no app authentication. The native helper uses the macOS application run loop and LaunchServices; direct terminal and `/dev/cu` experiments did not work. Both senders require CONFIG, all job writes, and a fresh completion reply. Neither automatically retries a failed print.

BLE caused horizontal wrapping and altered binary data. Its experimental implementation was removed. The exact TSPL framing and retained findings are in [RESEARCH.md](RESEARCH.md); captured fixtures live under `test/fixtures/labelnize`.

## Origin and credits

Born as “print a [glyphcss](https://github.com/apresmoi/glyphcss) render on a sticker.” The CLI takes bitmaps and remains independent; the website uses published glyphcss packages. [nelko-p21-print](https://github.com/merlinschumacher/nelko-p21-print) and its capture tooling provided useful prior work on a sibling printer.
