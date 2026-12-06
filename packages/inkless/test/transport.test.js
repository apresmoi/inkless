import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openMacTransport } from "../src/node/transports/macos.js";
import { encodeFrame, FrameDecoder } from "../src/node/frames.js";
import { pm290, runSession } from "../src/core/index.js";

const fake = fileURLToPath(new URL("fake-helper.js", import.meta.url));
const launch = (mode) => (args) => spawn(process.execPath, [fake, ...args], { stdio: "ignore", env: { ...process.env, FAKE_MODE: mode } });

test("frames survive any split", () => {
  const stream = Uint8Array.from([...encodeFrame("W", Uint8Array.of(1, 2, 3)), ...encodeFrame("Q")]);
  const decoder = new FrameDecoder();
  const frames = [];
  for (const byte of stream) frames.push(...decoder.push(Uint8Array.of(byte)));
  assert.deepEqual(frames.map((f) => [f.type, [...f.payload]]), [["W", [1, 2, 3]], ["Q", []]]);
});

test("helper socket: handshake, chunked print, completion, clean exit", async () => {
  const transport = await openMacTransport({ printer: pm290, launch: launch("ok") });
  assert.equal(transport.mtu, 300);
  const job = pm290.buildJob({ bits: new Uint8Array(384 * 64).fill(1), width: 384, height: 64 });
  const result = await runSession({ transport, printer: pm290, job });
  await transport.close();
  assert.equal(result.bytesWritten, job.length);
});

test("helper socket: missing completion fails without retrying", async () => {
  const transport = await openMacTransport({ printer: pm290, launch: launch("silent") });
  const job = pm290.buildJob({ bits: new Uint8Array(384 * 8).fill(1), width: 384, height: 8 });
  await assert.rejects(runSession({ transport, printer: pm290, job, timeouts: { completionMs: 100 } }), /completion timed out/);
  await transport.close();
});

test("helper errors reach the caller", async () => {
  await assert.rejects(openMacTransport({ printer: pm290, launch: launch("no-device") }), /no paired Bluetooth device/);
});

test("device list mode", async () => {
  const transport = await openMacTransport({ list: true, launch: launch("ok") });
  await transport.close();
  assert.deepEqual(transport.info.devices.map((d) => d.name), ["PM290"]);
});

test("a helper that cannot launch leaves nothing open", async () => {
  const launch = () => { throw new Error("helper missing"); };
  await assert.rejects(openMacTransport({ printer: pm290, launch }), /helper missing/);
  // If the socket server had leaked, this process would never exit and the run would hang.
});

test("helper socket: BLE mode passes --ble, skips Classic flags, honors 127-byte MTU", async () => {
  const seenArgs = [];
  const captureLaunch = (args) => {
    seenArgs.push(...args);
    return launch("ok")(args);
  };
  const transport = await openMacTransport({ printer: pm290, ble: true, launch: captureLaunch });
  assert.ok(seenArgs.includes("--ble"));
  assert.ok(!seenArgs.includes("--require-paired"));
  assert.ok(!seenArgs.includes("--open-baseband"));
  assert.equal(transport.mtu, 127);
  const job = pm290.buildJob({ bits: new Uint8Array(384 * 16).fill(1), width: 384, height: 16 });
  const result = await runSession({ transport, printer: pm290, job });
  await transport.close();
  assert.equal(result.bytesWritten, job.length);
  assert.equal(result.completed, true);
});

test("a missing helper app fails before opening a socket", async () => {
  const saved = process.env.INKLESS_MACOS_HELPER;
  process.env.INKLESS_MACOS_HELPER = "/nonexistent/InklessBluetooth.app";
  try {
    await assert.rejects(openMacTransport({ list: true }), /helper is missing/);
  } finally {
    if (saved === undefined) delete process.env.INKLESS_MACOS_HELPER; else process.env.INKLESS_MACOS_HELPER = saved;
  }
});
