# Apple CoreBluetooth BLE byte pipe (macOS and iOS)

`InklessBLEPipe.h` and `InklessBLEPipe.m` implement the CoreBluetooth BLE byte
pipe shared by the macOS helper app and the future iOS Capacitor plugin. They
depend only on `Foundation` and `CoreBluetooth` (no `AppKit` or `UIKit`).

All printer protocol logic (PM290 TSPL jobs, HP6-C frames, handshakes,
completion parsing, `runSession`) stays in `packages/inkless/src/core`.

## Plugging into the iOS Capacitor app (`packages/app`)

1. Add `InklessBLEPipe.h` and `InklessBLEPipe.m` to the Capacitor iOS plugin
   target (expose `InklessBLEPipe.h` via the plugin's bridging header or module
   map so Swift can import `InklessBLEPipe` directly).
2. Add `NSBluetoothAlwaysUsageDescription` to the iOS app's `Info.plist`.
3. Map the Capacitor plugin methods onto `InklessBLEPipe`:
   - `scan`: `InklessBLEPipe.scan(withTimeout: 4.0) { devices, error in ... }`
   - `open`: create `InklessBLEOptions` (`name` or `address`), instantiate
     `InklessBLEPipe(options:)`, set `onOpen`, `onData`, `onError`, call `open()`.
     Forward `onData` bytes to JS as base64 or a byte array event.
   - `write`: call `pipe.write(data) { error in ... }`.
   - `close`: call `pipe.close()`.
4. On the JS side, wrap the Capacitor plugin as a `Transport` (`{ write, onData, mtu }`)
   and pass it straight into `runSession({ transport, printer, job })`.

## Verified GATT layout (PM290 and HP6-C)

Both printers share the same BLE GATT service and characteristic UUIDs:

- Service: `FF00`
- Write: `FF02` (`CBCharacteristicWriteWithoutResponse`)
- Replies notify: `FF01`
- Flow control notify: `FF03` (`02 <lo> <hi>` reports max packet size: `127` bytes
  on PM290, `127`..`192` bytes on HP6-C; `01 <n>` reports credits)
- Chunk pacing: `12 ms` minimum between writes, clamped to `min(announcedChunk,
  maximumWriteValueLength(for: .withoutResponse))`.
- No Jieli RCSP authentication and no NUL scrubbing are required. Never send
  RCSP opcode 11 (`switch-device`) on `AE01`.
