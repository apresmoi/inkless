import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { inflateSync } from "node:zlib";
import {
  buildTsplJob, unpackRows, decodePbm, encodePbm, packRows, dither, countInk, deflateWindow10,
  pm290, hp6, jd166, Pm290Replies, Hp6Replies, Jd166Replies, rasterRows, buildHp6Job, buildJd166Job, runSession,
} from "../src/core/index.js";

const fixtures = new URL("../../../test/fixtures/", import.meta.url);
const read = async (path) => new Uint8Array(await readFile(new URL(path, fixtures)));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function sameBytes(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  const at = actual.findIndex((b, i) => b !== expected[i]);
  assert.equal(at, -1, `${label}: first mismatch at byte ${at}`);
}

test("PM290 jobs match the captured vendor-app jobs byte for byte", async () => {
  const manifest = JSON.parse(new TextDecoder().decode(await read("labelnize/manifest.json")));
  for (const f of manifest.fixtures) {
    const raster = await read(`labelnize/${f.name}.raster.bin`);
    const job = await read(`labelnize/${f.name}.job.bin`);
    assert.equal(sha(job), f.job_sha256, `${f.name}: fixture digest`);
    sameBytes(buildTsplJob({ packed: raster, height: f.height_dots, density: f.density }), job, `${f.name} from packed rows`);
    // Same job through the printer interface, starting from unpacked bits.
    const bits = unpackRows(raster, f.width_dots, f.height_dots);
    sameBytes(pm290.buildJob({ bits, width: f.width_dots, height: f.height_dots, density: f.density, feedMm: 0 }), job, `${f.name} from bits`);
  }
});

test("PM290 labels carry blank paper after them out to the tear edge", () => {
  const job = pm290.buildJob({ bits: new Uint8Array(384 * 16).fill(1), width: 384, height: 16 });
  const text = new TextDecoder("latin1").decode(job);
  assert.equal(pm290.feedMm, 12);
  assert.match(text, /^SIZE 54\.0 mm,14\.0 mm\r\n/, "2 mm of art plus 12 mm of feed");
  const start = text.indexOf("BITMAP 0,0,48,112,1,") + "BITMAP 0,0,48,112,1,".length;
  assert.ok(job.subarray(start, start + 48 * 16).every((b) => b === 0x00), "art burns");
  assert.ok(job.subarray(start + 48 * 16, start + 48 * 112).every((b) => b === 0xff), "feed stays blank");
});

test("PM290 SIZE keeps eighth-millimetre heights", () => {
  const job = buildTsplJob({ packed: new Uint8Array(48 * 13), height: 13 });
  assert.match(new TextDecoder().decode(job.subarray(0, 40)), /^SIZE 54\.0 mm,1\.625 mm\r\n/);
});

test("HP6-C jobs match the hardware-verified Swift CLI byte for byte", async () => {
  const { width, height, bits } = decodePbm(await read("hp6c/card.landscape.pbm"));
  sameBytes(hp6.buildJob({ bits, width, height, density: 9 }), await read("hp6c/card.swift.job.bin"), "normal");
  sameBytes(hp6.buildJob({ bits, width, height, density: 13 }), await read("hp6c/card.swift.dark.job.bin"), "dark");
});

test("HP6-C job frames: speed, density, start, mode, raster, end", () => {
  const job = buildHp6Job(new Uint8Array(12 * 288).fill(0x5a), { density: 13, firstSequence: 5 });
  const commands = [];
  for (let at = 0; at < job.length;) {
    assert.equal(job[at], 0x64);
    const len = job[at + 3] | (job[at + 4] << 8);
    commands.push([job[at + 1], job[at + 2]]);
    assert.deepEqual([...job.subarray(at + 5 + len, at + 10 + len)], [0, 0, 0, 0, 0x9b]);
    at += len + 10;
  }
  assert.deepEqual(commands.map(([c]) => c), [0x0a, 0x09, 0x03, 0x02, ...Array(12).fill(0x00), 0x03]);
  assert.deepEqual(commands.map(([, s]) => s), commands.map((_, i) => 5 + i));
});

test("HP6-C raster turns a quarter turn and centres", () => {
  const corner = new Uint8Array(36 * 96);
  corner[0] = 0x80; // top-left dot of a full 288 x 96 label
  const rows = rasterRows(corner, 36, 96);
  const inked = [...rows.entries()].filter(([, b]) => b);
  assert.deepEqual(inked, [[287 * 12, 0x80]]);
  assert.throws(() => rasterRows(new Uint8Array(37 * 8), 37, 8), /holds 288/);
});

test("PM290 replies: CONFIG handshake, completion only after arm, split-safe", () => {
  const r = new Pm290Replies();
  r.feed([0x63, 0x00]);
  assert.equal(r.done, false, "completion before arm is stale");
  const config = [...new TextEncoder().encode("CONFIG "), 0x63, 0x00, 0x00, 0x01, 0, 0, 6, 2, 0, 0, 0x0d, 0x0a];
  r.feed(config.slice(0, 8));
  assert.equal(r.handshake, false);
  r.feed(config.slice(8));
  assert.equal(r.handshake, true);
  r.arm();
  r.feed([0xf0, 0x63, 0x00, 0xf2]); // ack with an embedded 63 00
  r.feed([0x63, 0x20, 0x63, 0x00, 0x01]); // progress with an embedded 63 00
  assert.equal(r.done, false);
  r.feed([0x63]);
  assert.equal(r.done, false);
  r.feed([0x00]);
  assert.equal(r.done, true);
});

test("HP6-C replies: serial handshake, printing then idle completes", () => {
  const serial = [0x64, 0xf2, 0x04, 0x12, 0x00, ...new TextEncoder().encode("HP6-CWBU2510100825"), 0xa3, 0x5c, 0x34, 0x12, 0x9b];
  const printing = [0x64, 0xff, 0x31, 0x08, 0x00, 0x01, 0x08, 0x0b, 0x10, 0x09, 0x03, 0x19, 0x58, 0x50, 0x59, 0x34, 0x12, 0x9b];
  const idle = [0x64, 0xff, 0x37, 0x08, 0x00, 0x01, 0x08, 0x03, 0x10, 0x09, 0x03, 0x19, 0x58, 0x4b, 0x5a, 0x34, 0x12, 0x9b];
  const r = new Hp6Replies();
  r.feed(serial.slice(0, 6));
  assert.equal(r.handshake, false);
  r.feed(serial.slice(6));
  assert.equal(r.handshake, true);
  r.feed(printing);
  r.arm(); // printing seen before arm must not complete the next job
  r.feed(idle);
  assert.equal(r.done, false);
  r.feed(printing);
  r.feed(idle.slice(0, 9));
  assert.equal(r.done, false);
  r.feed(idle.slice(9));
  assert.equal(r.done, true);
  const broken = new Hp6Replies();
  broken.feed([...serial.slice(0, -1), 0x00]);
  assert.equal(broken.handshake, false, "a frame without its terminator is skipped");
});

test("deflateWindow10 round-trips with strict zlib windowBits=10 and Adler-32", () => {
  const cases = [
    new Uint8Array(0),
    new Uint8Array([1, 2, 3, 4, 5]),
    new Uint8Array(208 * 200),
    new Uint8Array(208 * 160).fill(0xff),
    Uint8Array.from({ length: 208 * 400 }, (_, i) => ((i / 208) | 0) % 7 === 0 ? 0xaa : (i % 208 === 0 ? 0x80 : 0)),
    new Uint8Array(randomBytes(80000)),
  ];
  for (const input of cases) {
    const payload = deflateWindow10(input);
    // Zlib header for windowBits=10: CMF=0x28, FLG=0x15 ((0x2815 % 31) === 0)
    const wrapped = new Uint8Array(2 + payload.length);
    wrapped[0] = 0x28;
    wrapped[1] = 0x15;
    wrapped.set(payload, 2);
    sameBytes(new Uint8Array(inflateSync(wrapped, { windowBits: 10 })), input, `len=${input.length}`);
  }
});

test("JD-166 jobs match CPrinterPeriPage framing and decompress cleanly with windowBits=10", () => {
  const height = 32;
  const bits = new Uint8Array(160 * height).fill(1); // narrower than 1664: should be centred
  const job = jd166.buildJob({ bits, width: 160, height, density: 4, feedMm: 12 });
  // Prelude: start (10 ff fe 01), media roll (10 ff 10 03 01), init (1b 40 00), density 4 (10 ff 10 00 04), align center (1b 61 01)
  assert.deepEqual([...job.subarray(0, 20)], [
    0x10, 0xff, 0xfe, 0x01,
    0x10, 0xff, 0x10, 0x03, 0x01,
    0x1b, 0x40, 0x00,
    0x10, 0xff, 0x10, 0x00, 0x04,
    0x1b, 0x61, 0x01,
  ]);
  // 1F 00 header: width=208 (0x00d0), height=32 (0x0020)
  assert.deepEqual([...job.subarray(20, 26)], [0x1f, 0x00, 0x00, 0xd0, 0x00, 0x20]);
  const payloadLen = ((job[26] << 24) | (job[27] << 16) | (job[28] << 8) | job[29]) >>> 0;
  const payload = job.subarray(30, 30 + payloadLen);
  const tail = [...job.subarray(30 + payloadLen)];
  assert.deepEqual(tail, [0x1b, 0x4a, 96, 0x10, 0x50, 0x10, 0xff, 0xfe, 0x45]);
  // Inflate payload with windowBits=10 and verify centred artwork
  const wrapped = new Uint8Array(2 + payload.length);
  wrapped[0] = 0x28;
  wrapped[1] = 0x15;
  wrapped.set(payload, 2);
  const raw = new Uint8Array(inflateSync(wrapped, { windowBits: 10 }));
  assert.equal(raw.length, 208 * height);
  const unpacked = unpackRows(raw, 1664, height);
  assert.equal(countInk(unpacked), 160 * height);
  assert.equal(unpacked[0], 0);
  assert.equal(unpacked[Math.floor((1664 - 160) / 2)], 1);

  // Folded paper uses media 0x00 and 1D 0C form feed instead of 10 50 cut line
  const foldJob = buildJd166Job({ packed: new Uint8Array(208 * 8), height: 8, media: "fold" });
  assert.equal(foldJob[8], 0x00);
  assert.deepEqual([...foldJob.subarray(foldJob.length - 6)], [0x1d, 0x0c, 0x10, 0xff, 0xfe, 0x45]);
});

test("JD-166 replies: device-info handshake, 2-byte status frames, completion on 0xAA", () => {
  const info = new TextEncoder().encode("JD-166_77E0|98:52:11:00:77:E0|21:19:85:00:77:E0|V2.0.2|D4352B382601061|100|20");
  const r = new Jd166Replies();
  r.feed([0xaa]); // stale before arm
  assert.equal(r.done, false);
  r.feed(info.subarray(0, 30));
  assert.equal(r.handshake, false);
  r.feed(info.subarray(30));
  assert.equal(r.handshake, true);
  assert.equal(r.info?.firmware, "V2.0.2");
  assert.equal(r.info?.battery, 100);
  r.arm();
  r.feed([0x4f, 0x4b]); // OK density ack
  r.feed([0xfb, 0x00]); // printing
  r.feed([0xfb, 0xaa]); // 0xAA inside a 2-byte FB status frame must NOT complete
  assert.equal(r.done, false);
  r.feed([0xff, 0x01]);
  assert.equal(r.error, "out of paper");
  assert.equal(r.done, false);
  r.feed([0xaa]);
  assert.equal(r.done, true);
});

/** A pretend printer on the far end of a transport. */
function fakeTransport(printer, { complete = true } = {}) {
  let listener = () => {};
  const sent = [];
  return {
    sent,
    mtu: 200,
    onData: (fn) => (listener = fn),
    async write(bytes) {
      sent.push(Uint8Array.from(bytes));
      const reply = (b) => setTimeout(() => listener(Uint8Array.from(b)), 1);
      if (bytes[0] === 0x43) reply([...new TextEncoder().encode("CONFIG "), 0, 0, 1, 0, 0, 6, 2, 0, 0, 0, 0x0d, 0x0a]);
      if (bytes[0] === 0x64 && bytes[1] === 0x12) reply([0x64, 0xf2, 1, 1, 0, 0x41, 0, 0, 0x34, 0x12, 0x9b]);
      if (bytes[0] === 0x10 && bytes[1] === 0xff && bytes[2] === 0x70) {
        reply(new TextEncoder().encode("JD-166_77E0|98:52:11:00:77:E0|21:19:85:00:77:E0|V2.0.2|D4352B382601061|100|20"));
      }
      const all = sent.reduce((n, b) => n + b.length, 0);
      if (complete && printer.id === "pm290" && bytes.at(-1) === 0x0a && all > 100) reply([0x63, 0x00]);
      if (complete && printer.id === "hp6" && all > 100 && [0x01, 0x20, 0x03, 0, 0, 0, 0, 0x9b].every((b, i) => bytes[bytes.length - 8 + i] === b)) {
        reply([0x64, 0xff, 1, 3, 0, 0, 0, 0x08, 0, 0, 0x34, 0x12, 0x9b]);
        reply([0x64, 0xff, 2, 3, 0, 0, 0, 0x00, 0, 0, 0x34, 0x12, 0x9b]);
      }
      if (complete && printer.id === "jd166" && bytes.length >= 4 && [0x10, 0xff, 0xfe, 0x45].every((b, i) => bytes[bytes.length - 4 + i] === b)) {
        reply([0x4f, 0x4b, 0xfb, 0x00, 0xaa]);
      }
    },
  };
}

test("session: handshake only sends nothing else", async () => {
  for (const printer of [pm290, hp6, jd166]) {
    const t = fakeTransport(printer);
    const result = await runSession({ transport: t, printer });
    assert.deepEqual(result, { handshake: true, bytesWritten: 0, completed: false });
    assert.equal(t.sent.length, 1);
  }
});

test("session: prints in MTU-sized chunks and waits for completion", async () => {
  for (const printer of [pm290, hp6, jd166]) {
    const bits = new Uint8Array(96 * 40).fill(1);
    const job = printer.buildJob({ bits, width: 96, height: 40 });
    const t = fakeTransport(printer);
    const result = await runSession({ transport: t, printer, job });
    assert.equal(result.bytesWritten, job.length);
    assert.ok(t.sent.slice(1).every((b) => b.length <= 200));
  }
});

test("session: a missing completion fails instead of retrying", async () => {
  const job = pm290.buildJob({ bits: new Uint8Array(384 * 8).fill(1), width: 384, height: 8 });
  const t = fakeTransport(pm290, { complete: false });
  await assert.rejects(runSession({ transport: t, printer: pm290, job, timeouts: { completionMs: 50 } }), /completion timed out/);
  assert.equal(t.sent.reduce((n, b) => n + b.length, 0), pm290.handshake.length + job.length, "job sent once");
});

test("dither styles keep size, and PBM round-trips", () => {
  const gray = Float32Array.from({ length: 64 * 8 }, (_, i) => (i % 64) * 4);
  for (const style of ["threshold", "floyd", "atkinson", "ordered"]) {
    const bits = dither(gray, 64, 8, style);
    assert.equal(bits.length, 64 * 8);
    assert.ok(countInk(bits) > 0 && countInk(bits) < 64 * 8, style);
    const back = decodePbm(encodePbm(bits, 64, 8));
    assert.deepEqual([back.width, back.height], [64, 8]);
    assert.deepEqual(packRows(back.bits, 64, 8), packRows(bits, 64, 8));
  }
});

test("label lists: 1-based ranges in, 0-based indexes out, and back", async () => {
  const { parsePageList, formatPageList } = await import("../src/core/index.js");
  assert.deepEqual(parsePageList("4-5", 6), [3, 4]);
  assert.deepEqual(parsePageList("5, 1,2-3,2", 6), [0, 1, 2, 4]);
  assert.equal(formatPageList([0, 1, 2, 4, 6, 7]), "1-3,5,7-8");
  assert.throws(() => parsePageList("7", 6), /from 1 to 6/);
  assert.throws(() => parsePageList("a", 6), /not a label number/);
});
