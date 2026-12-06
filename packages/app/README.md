# @inkless/app

Android wrapper around `@inkless/console` using Capacitor and Classic Bluetooth SPP (RFCOMM channel 1) for the PM290 (48 mm roll) and HP6-C (36 x 12 mm labels).

## Architecture

- **Shared console**: mounts `<InklessConsole>` from `@inkless/console` directly, without forking it.
- **Shared protocol engine**: all handshakes, job framing, 512-byte chunk pacing, and completion parsing run in `packages/inkless/src/core` (`runSession`, `pm290`, `hp6`).
- **Small byte-pipe interface**: `src/bluetooth/pipe.ts` defines `BytePipe` (`listDevices`, `open`, `write`, `onData`, `onClose`, `close`). Android implements it in `InklessBluetoothPlugin.java` + `SppBytePipe.java` over Classic SPP RFCOMM channel 1. An iOS transport can implement `BytePipe` and slot into `createNativeConnection` without changing the console or protocol code.
- **Android App Links**: `https://inkless.sh/label/...`, `/image/...`, and `/blueprint/...` open the app when installed (verified via `site/public/.well-known/assetlinks.json`), and fall back to the website otherwise.

## Build a debug APK from a clean state

Prerequisites: Node 22+, JDK 17 (e.g. Homebrew `openjdk@17`), and the Android SDK (default `~/Library/Android/sdk`).

```sh
npm install
npm run build:android -w @inkless/app
```

The debug APK is written to:

```text
packages/app/android/app/build/outputs/apk/debug/app-debug.apk
```

## Tests

```sh
npm test -w @inkless/app
cd packages/app/android && JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home ./gradlew testDebugUnitTest
```

## How an assistant should build a print link

When a person on a phone asks an assistant (Claude, ChatGPT, Gemini) for a label, the assistant should reply with a single `https://inkless.sh` link that carries the label in its URL hash. Tapping that link opens the inkless app on Android (with the label ready to print) or the website if the app is not installed.

Two link forms are supported:

1. **Full design link** (works for any custom layout, text, QR code, barcode, or multi-page label):
   - Build a version 1 design JSON object (see `packages/inkless/src/core/design/schema.js`):
     ```json
     {
       "version": 1,
       "title": "USB-C cables",
       "printer": "pm290",
       "size": { "widthMm": 48, "heightMm": 30 },
       "pages": [
         {
           "id": "p1",
           "elements": [
             { "id": "t1", "type": "text", "x": 3, "y": 4, "w": 42, "h": 12, "text": "USB-C", "weight": 700, "align": "center" },
             { "id": "t2", "type": "text", "x": 3, "y": 17, "w": 42, "h": 8, "text": "Drawer 2", "align": "center" }
           ]
         }
       ]
     }
     ```
   - For the HP6-C tape printer, set `"printer": "hp6"` and `"size": { "widthMm": 36, "heightMm": 12 }`.
   - Compress the UTF-8 JSON with raw deflate (`deflate-raw`), encode it as unpadded `base64url` (`+` -> `-`, `/` -> `_`, strip `=`), and place it in the `#d=` hash:
     ```text
     https://inkless.sh/label/#d=<base64url-deflate-raw-json>
     ```
   - With the `inkless` package or CLI, generate the exact link using `shareLink(design)` or `npx inkless console link design.json`.

2. **Format shortcut link** (opens a built-in format ready to fill in):
   ```text
   https://inkless.sh/label/#format=parts-bin&printer=pm290
   ```
   Useful built-in format IDs include `parts-bin`, `cable-flag`, `wifi-qr`, `shipping`, `name-badge`, `storage-box`, and `hp6-tape` (use `npx inkless formats` for the full list).

Keep links under ~2000 characters when possible (avoid embedding large bitmaps in the URL; prefer text, shapes, paths, QR codes, and barcodes).
