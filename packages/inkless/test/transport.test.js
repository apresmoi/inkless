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

// A stand-in for the Linux and Windows helpers: opens, acknowledges each write, echoes it back.
const STDIO_HELPER = `
const head = (t, n) => { const b = Buffer.alloc(5); b[0] = t.charCodeAt(0); b.writeUInt32BE(n, 1); return b; };
const send = (t, p = Buffer.alloc(0)) => process.stdout.write(Buffer.concat([head(t, p.length), p]));
send("O", Buffer.from(JSON.stringify({ mtu: 300, name: "PM290", address: "82:A7:35:02:F3:E2", port: "COM5" })));
let buf = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32BE(1)) {
    const t = String.fromCharCode(buf[0]), p = buf.subarray(5, 5 + buf.readUInt32BE(1));
    buf = buf.subarray(5 + p.length);
    if (t === "Q") process.exit(0);
    if (t === "W") { send("A"); send("D", p); }
  }
});`;

test("Windows: the serial port helper opens by address, writes, echoes and quits", async () => {
  const { openWindowsTransport } = await import("../src/node/transports/windows.js");
  let launched;
  const transport = await openWindowsTransport({
    printer: pm290,
    address: "82:A7:35:02:F3:E2",
    launch: (args) => { launched = args; return spawn(process.execPath, ["-e", STDIO_HELPER]); },
  });
  assert.equal(launched.at(-2), "-Address");
  assert.equal(launched.at(-1), "82:A7:35:02:F3:E2");
  assert.equal(transport.info.port, "COM5");
  assert.equal(transport.mtu, 300);
  const heard = new Promise((resolve) => transport.onData(resolve));
  await transport.write(new Uint8Array([1, 2, 3]));
  assert.deepEqual([...(await heard)], [1, 2, 3]);
  await transport.close();
});

test("picking a printer by name needs exactly one match", async () => {
  const { pickAddress } = await import("../src/node/transports/child.js");
  const devices = [{ address: "A", name: "PM290" }, { address: "B", name: "WH-1000XM5" }];
  assert.equal(pickAddress(devices, { printer: pm290 }, "pair it"), "A");
  assert.throws(() => pickAddress([], { printer: pm290 }, "pair it in Windows Bluetooth settings"), /pair it in Windows Bluetooth settings or pass --address/);
  assert.throws(() => pickAddress([...devices, { address: "C", name: "pm290 b" }], { printer: pm290 }, "pair it"), /several/);
});
