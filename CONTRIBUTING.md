# Contributing

Thanks for helping. Small, focused pull requests are the easiest to review, and the most
welcome one is a new printer.

## Before you open a PR

```sh
make check
cd site && npm ci && npm test && npm run check && npm run build && npm run check:pages
```

`make check` needs no printer; on Linux run `npm install && npm test` instead. Run the
site commands only if you touched `site/`.
CI runs the same checks, and only for the parts your pull request changes.

## Add a printer

You need the printer, its phone app, and an Android phone (iPhones can't record Bluetooth
traffic). It is easiest for a printer that uses Classic Bluetooth SPP, like both
printers here.

### 1. Record the app printing

1. On Android, turn on **Developer options**, then **Enable Bluetooth HCI snoop log**.
   Turn Bluetooth off and on.
2. In the printer's app, print [`test/fixtures/labelnize/card.png`](test/fixtures/labelnize/card.png)
   twice, then a second simple image. Keep the printed labels.
3. Pull the log with `adb bugreport bugreport.zip` and find `btsnoop_hci.log` inside it.
4. Open it in Wireshark and filter for `btrfcomm` (Classic SPP) or `btatt` (BLE). The
   bytes the phone sends are the job; what comes back is the printer's replies.

Save the bytes of one complete job and the image that made it under
`test/fixtures/<printer>/`, the way [`test/fixtures/labelnize`](test/fixtures/labelnize)
does. Don't commit the whole log: it holds addresses of your other devices.

### 2. Work out the job

Answer these from the capture and write them up as a new section in
[RESEARCH.md](RESEARCH.md):

- **Hello:** what the app sends first, and what the printer answers.
- **Framing:** how a command is wrapped (headers, lengths, checksums, terminators).
- **Raster:** dots per row, bytes per row, whether 1 means burn or skip, and which way
  the picture runs on the paper.
- **Done:** how the printer says the print finished.
- **Settings:** density, speed, paper size or gap commands.

The [HP6-C section](RESEARCH.md#hp6-c) is a worked example.

### 3. Add the printer

Use the HP6-C as the template:

- **Printer file:** one file in
  [`packages/inkless/src/core/printers/`](packages/inkless/src/core/printers/) with the
  job builder, the hello bytes and a reply parser that spots the hello answer and the
  "done" signal. [`hp6.js`](packages/inkless/src/core/printers/hp6.js) is the example.
- **Register it** in [`printers/index.js`](packages/inkless/src/core/printers/index.js).
  The CLI, the console and the website pick it up from there.
- **Test:** in [`packages/inkless/test/core.test.js`](packages/inkless/test/core.test.js),
  rebuild your captured job from its image and require the same bytes, and feed your
  captured replies to the parser.

`make check` must pass.

### 4. Print with inkless

Close the phone app, then print the same image the app printed:

```sh
make
npx inkless check --printer <yours>
npx inkless print test/fixtures/labelnize/card.png --printer <yours>
```

Take one photo with the label inkless printed next to the one the app printed. A short
video of it printing helps too.

### 5. Open a pull request

Add `?template=printer.md` to the pull request URL to use the
[printer template](.github/PULL_REQUEST_TEMPLATE/printer.md). It asks for the printer's
name and where you bought it, the photo, and the output of the two commands above. Add
your printer to the table in the [README](README.md#supported-printers).

## Licence

By contributing you agree that your contributions are licensed under the MIT licence.
