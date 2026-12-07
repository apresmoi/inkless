<p align="center">
  <img src="https://raw.githubusercontent.com/apresmoi/inkless/main/docs/assets/inkless-hero.webp" width="1280" alt="Labels printed with inkless: a parts bin label, a name badge, a Wi-Fi QR, a 3D pen piece and a cable flag.">
</p>

# inkless

Print stickers and labels on cheap Bluetooth thermal printers from your terminal or your
coding agent. No ink, no vendor app, no account.

[Website](https://inkless.sh) · [Label designer](https://inkless.sh/label/) · [Docs](https://inkless.sh/introduction/) · [GitHub](https://github.com/apresmoi/inkless)

## Printers

| Printer | Paper |
| --- | --- |
| **PM290** (also sold as Labelnize, TYPONOS) | 48 mm print on 54 mm sticker rolls, any length |
| **HP6-C** | 36 x 12 mm labels on 12 mm tape |
| **JD-166** (JADENS, PD-A4, PeriPage A40) | 208 mm print on A4 / US Letter sheets or rolls |

macOS, Windows and Linux, Node 22 or newer. Pair the printer in your Bluetooth settings and close its
phone app first. On macOS a small background app holds the Bluetooth link and asks for
permission the first time; on Linux inkless uses BlueZ.

## Use

```sh
npx inkless preview photo.jpg            # the exact black-and-white result as a PNG
npx inkless check                        # the printer answers; nothing prints
npx inkless print photo.jpg              # prints, then waits until the printer says done
npx inkless print "Hello\nworld" --size 48x20
npx inkless formats                      # 17 ready-made label and A4 formats
npx inkless print --format parts-bin --set name="M4 NUTS" --set bin=12
npx inkless blueprint duck.glb --method unfold --size 120 --out duck.json
npx inkless console                      # the label designer on a local page
npx inkless help                         # every command and option
```

- `print` and `preview` take an image, a text file, quoted text, `-` for stdin, or a
  [design file](https://inkless.sh/reference/design-format/) (JSON, one page per label).
- `--printer hp6 --address <MAC>` targets the HP6-C. It forgets its pairing whenever its
  phone app connects, so select it by address (`npx inkless printers` lists them).
- `--printer jd166` targets the JADENS JD-166 portable A4 printer (auto-uses pairing-free
  BLE on macOS, or Classic SPP once paired).
- `--style floyd|atkinson|ordered|threshold` picks how a photo's grays become dots.
- Nothing is retried on its own; a print succeeds only when the printer reports it finished.

## With your coding agent

```sh
npx inkless skill install                # any coding agent that reads skills
```

The agent drafts a label, opens it with `inkless console show label.json`, and waits with
`inkless console wait` while you adjust it in the browser. It prints only after you press
Approve.

## As a library

```js
import { renderDesign, getPrinter, runSession, listFormats, fillFormat } from "inkless"; // browser-safe
import { makeBlueprint, loadModel } from "inkless/blueprint";                             // 3D pen blueprints
import { openTransport } from "inkless/node";                                             // Bluetooth from Node
```

`renderDesign` turns a design into the exact dots each page burns, `getPrinter(id).buildJob`
turns dots into that printer's bytes, and `runSession` sends them over any transport with
`write`, `onData` and `mtu`.

MIT licensed.
