import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BYTES_PER_ROW,
  FORBIDDEN_BYTES,
  invertBits,
  sanitizeForBle,
  buildJobHeader,
  buildJobTrailer,
  buildJob,
} from "../src/lib/tspl.js";

function textOf(bytes) {
  return new TextDecoder().decode(bytes);
}

test("invertBits flips every bit exactly once (1=black raster -> 0=burn TSPL polarity)", () => {
  const input = Uint8Array.of(0x00, 0xff, 0b10101010, 0x0a);
  const inverted = invertBits(input);
  assert.deepEqual(Array.from(inverted), [0xff, 0x00, 0b01010101, 0xf5]);
});

test("buildJobHeader: SIZE height in mm is exactly heightDots / 8", () => {
  const cases = [
    [8, "1.0"],
    [96, "12.0"],
    [100, "12.5"],
    [360, "45.0"],
  ];
  for (const [heightDots, expectedMm] of cases) {
    const header = textOf(buildJobHeader({ heightDots, density: 10 }));
    assert.ok(
      header.includes(`SIZE 54.0 mm,${expectedMm} mm\r\n`),
      `expected SIZE mm ${expectedMm} for height ${heightDots}, got: ${header}`
    );
  }
});

test("job header: PRINT 1 comes before BITMAP, on its own line", () => {
  const header = textOf(buildJobHeader({ heightDots: 45, density: 10 }));
  const printIdx = header.indexOf("PRINT 1\r\n");
  const bitmapIdx = header.indexOf("BITMAP");
  assert.ok(printIdx >= 0 && bitmapIdx >= 0);
  assert.ok(printIdx < bitmapIdx, "PRINT 1 must precede BITMAP");
});

test("job header: exact field order and BITMAP width/height/mode", () => {
  const header = textOf(buildJobHeader({ heightDots: 45, bytesPerRow: 48, density: 10 }));
  assert.equal(
    header,
    "SIZE 54.0 mm,5.6 mm\r\n" +
      "DIRECTION 0,0\r\n" +
      "DENSITY 10\r\n" +
      "CLS\r\n" +
      "PRINT 1\r\n" +
      "BITMAP 0,0,48,45,1,"
  );
});

test("job trailer: ALLEND with no separator before it, CRLF-terminated", () => {
  const trailer = textOf(buildJobTrailer());
  assert.equal(trailer, "ALLEND\r\n\r\n");
});

test("buildJob: full byte layout concatenates header + sanitized payload + trailer with no gaps", () => {
  const heightDots = 8;
  const packedBytes = new Uint8Array(BYTES_PER_ROW * heightDots).fill(0xff);
  const job = buildJob({ heightDots, packedBytes, density: 10 });

  assert.equal(job.bytes.length, job.header.length + job.payload.length + job.trailer.length);
  assert.deepEqual(job.bytes.subarray(0, job.header.length), job.header);
  assert.deepEqual(
    job.bytes.subarray(job.header.length, job.header.length + job.payload.length),
    job.payload
  );
  assert.deepEqual(job.bytes.subarray(job.header.length + job.payload.length), job.trailer);

  // BITMAP bytes flow directly into ALLEND with nothing in between.
  const asText = textOf(job.bytes);
  assert.ok(asText.endsWith("ALLEND\r\n\r\n"));
});

test("buildJob rejects a payload whose length doesn't match bytesPerRow * heightDots", () => {
  assert.throws(() => {
    buildJob({ heightDots: 8, packedBytes: new Uint8Array(10) });
  }, /does not match/);
});

test("sanitizeForBle: no output byte is ever in the forbidden set", () => {
  const bytesPerRow = 8;
  const rows = 12;
  const input = new Uint8Array(bytesPerRow * rows);
  for (let i = 0; i < input.length; i++) input[i] = i % 32; // sweeps through every low byte value repeatedly
  const output = sanitizeForBle(input, bytesPerRow);
  for (const b of output) {
    assert.ok(!FORBIDDEN_BYTES.has(b), `byte 0x${b.toString(16)} is still forbidden`);
  }
});

test("sanitizeForBle: already-safe bytes are never altered", () => {
  const bytesPerRow = 6;
  const input = Uint8Array.of(0x01, 0x7f, 0xff, 0x42, 0x99, 0xaa, 0x00, 0x0a, 0x0d, 0x1a, 0x55, 0x66);
  const output = sanitizeForBle(input, bytesPerRow);
  for (let i = 0; i < input.length; i++) {
    if (!FORBIDDEN_BYTES.has(input[i])) {
      assert.equal(output[i], input[i], `safe byte at index ${i} was altered`);
    }
  }
});

test("sanitizeForBle: exactly one bit is added per unsafe byte", () => {
  const bytesPerRow = 5;
  const input = Uint8Array.of(0x00, 0x0a, 0x0d, 0x1a, 0xff);
  const output = sanitizeForBle(input, bytesPerRow);
  for (let i = 0; i < 4; i++) {
    const added = output[i] ^ input[i];
    assert.ok(added !== 0, `byte at ${i} was not changed`);
    assert.equal(added & (added - 1), 0, `more than one bit changed at index ${i} (0x${added.toString(16)})`);
    assert.equal(output[i] & input[i], input[i], `sanitize must only set bits, not clear them, at index ${i}`);
  }
  assert.equal(output[4], 0xff, "already-safe byte must be untouched");
});

test("sanitizeForBle: the spared bit position varies by row so losses scatter diagonally, not in a vertical stripe", () => {
  const bytesPerRow = 8;
  // one forbidden 0x00 byte per row, all in column 0
  const input = new Uint8Array(bytesPerRow * 8);
  const output = sanitizeForBle(input, bytesPerRow);
  const firstColBytes = [];
  for (let row = 0; row < 8; row++) firstColBytes.push(output[row * bytesPerRow]);
  // (row + col) % 8 with col=0 walks 0..7, and 0x00's first candidate bit
  // never collides with the forbidden set (no single-bit value is forbidden),
  // so each row's repaired byte is a distinct single-bit mask.
  assert.deepEqual(firstColBytes, [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01]);
  const distinctPositions = new Set(firstColBytes);
  assert.equal(distinctPositions.size, 8, "expected a distinct spared bit per row, not a fixed column");
});

test("sanitizeForBle: 0x0A|0x10 == 0x1A trap — a naive single-candidate fix would reintroduce a forbidden byte", () => {
  // (row + col) % 8 === 3 means the first bit tried is mask 0x10, and
  // 0x0A | 0x10 === 0x1A, which is itself forbidden. The sanitizer must
  // reject that candidate and keep walking instead of emitting 0x1A.
  const bytesPerRow = 8;
  const row = 0;
  const col = 3;
  const input = new Uint8Array(bytesPerRow);
  input[row * bytesPerRow + col] = 0x0a;
  const output = sanitizeForBle(input, bytesPerRow);
  const fixed = output[row * bytesPerRow + col];

  assert.notEqual(fixed, 0x1a, "sanitizer reintroduced the forbidden 0x1A byte");
  assert.ok(!FORBIDDEN_BYTES.has(fixed));
  assert.equal(fixed, 0x0e, "expected the walk to skip 0x10 (->0x1A) and 0x08 (no-op) and land on 0x04 (->0x0E)");
});

test("buildJob applies the BLE sanitiser to the payload by default", () => {
  const heightDots = 1;
  const packedBytes = new Uint8Array(BYTES_PER_ROW).fill(0x00);
  const job = buildJob({ heightDots, packedBytes, density: 10, sanitize: true });
  for (const b of job.payload) assert.ok(!FORBIDDEN_BYTES.has(b));
});

test("buildJob can skip sanitizing (classic SPP is binary-safe)", () => {
  const heightDots = 1;
  const packedBytes = new Uint8Array(BYTES_PER_ROW).fill(0x00);
  const job = buildJob({ heightDots, packedBytes, density: 10, sanitize: false });
  assert.deepEqual(job.payload, packedBytes);
});
