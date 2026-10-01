import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BYTES_PER_ROW,
  invertBits,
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
    [45, "5.625"],
    [96, "12.0"],
    [100, "12.5"],
    [101, "12.625"],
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
    "SIZE 54.0 mm,5.625 mm\r\n" +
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

test("buildJob: full byte layout concatenates header + raw payload + trailer with no gaps", () => {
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

test("buildJob preserves every binary value by default", () => {
  const heightDots = 8;
  const packedBytes = Uint8Array.from({ length: BYTES_PER_ROW * heightDots }, (_, i) => i % 256);
  const job = buildJob({ heightDots, packedBytes });
  assert.deepEqual(job.payload, packedBytes);
  assert.notEqual(job.payload, packedBytes, "job owns its bytes");
});
