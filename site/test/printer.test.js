import { test } from "node:test";
import assert from "node:assert/strict";
import { ROW_PACE_MS, isWebBluetoothSupported, parseStatusNotification } from "../src/lib/printer.js";

// printer.js's connect()/print() need real Web Bluetooth GATT objects and
// aren't unit-testable under node:test (no navigator.bluetooth) — this
// covers the pure exports only, same scope discipline as the existing
// raster.test.js/tspl.test.js pure-function coverage.

test("ROW_PACE_MS is exported for the stage's print-time readout", () => {
  assert.equal(typeof ROW_PACE_MS, "number");
  assert.ok(ROW_PACE_MS > 0);
});

test("isWebBluetoothSupported is false under node:test (no navigator.bluetooth)", () => {
  assert.equal(isWebBluetoothSupported(), false);
});

test("parseStatusNotification recognizes ack and complete frames", () => {
  assert.deepEqual(parseStatusNotification(Uint8Array.of(0xf0, 0x00, 0x00, 0x10)), { type: "ack", byteLength: 16 });
  assert.deepEqual(parseStatusNotification(Uint8Array.of(0x63, 0x00)), { type: "complete" });
  assert.equal(parseStatusNotification(Uint8Array.of(0x01, 0x02)).type, "unknown");
});
