import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildJob,
  invertBits,
} from "../src/lib/tspl.js";

const fixtureDir = new URL("../../test/fixtures/labelnize/", import.meta.url);
const manifest = JSON.parse(await readFile(new URL("manifest.json", fixtureDir), "utf8"));

const captured = {
  card: {
    widthDots: 384,
    heightDots: 104,
    density: 10,
    headerBytes: 83,
    bitmapBytes: 4992,
    trailerBytes: 10,
    jobBytes: 5085,
    jobSha256: "0a8b763f72b2af7cf41f6a7b8cdf3a76bde7a95e6fdd2183e9d782e5a2e552af",
    rasterSha256: "6d79ff0f6f6216bd839b7b456f66b17ac1a88d7779144a2dc933dc0a4a1f64e7",
  },
  ruler: {
    widthDots: 384,
    heightDots: 136,
    density: 10,
    headerBytes: 83,
    bitmapBytes: 6528,
    trailerBytes: 10,
    jobBytes: 6621,
    jobSha256: "f588c40dc0fbd31f4b7a5518bafd7b07e59b3a9b48d5df8ad95f2f014be4e4e4",
    rasterSha256: "4269a541232660a68b993b99f7cccae6b3f2b081f22c4646581c3ee90bb68efb",
  },
};

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertBytesEqual(actual, expected, message) {
  assert.equal(actual.length, expected.length, `${message}: byte length`);
  const mismatch = actual.findIndex((byte, index) => byte !== expected[index]);
  assert.equal(
    mismatch,
    -1,
    mismatch < 0
      ? message
      : `${message}: first mismatch at byte ${mismatch} ` +
          `(actual 0x${actual[mismatch].toString(16).padStart(2, "0")}, ` +
          `expected 0x${expected[mismatch].toString(16).padStart(2, "0")})`
  );
}

async function loadFixture(name) {
  const [raster, job] = await Promise.all([
    readFile(new URL(`${name}.raster.bin`, fixtureDir)),
    readFile(new URL(`${name}.job.bin`, fixtureDir)),
  ]);
  return { raster: new Uint8Array(raster), expectedJob: new Uint8Array(job) };
}

test("Labelnize fixtures retain their capture provenance, dimensions, and digests", async () => {
  assert.equal(
    manifest.origin,
    "Labelnize Android installed app; successful physical prints captured locally on 2026-09-10"
  );
  assert.equal(manifest.input_convention, "raster.bin: row-major MSB-first, 1 = black; png is the same final raster");
  assert.match(manifest.scope, /Does not assert parity.*BLE transport/);
  assert.deepEqual(manifest.fixtures.map(({ name, transport }) => [name, transport]), [
    ["card", "classic-spp"],
    ["ruler", "classic-spp"],
  ]);

  for (const fixture of manifest.fixtures) {
    const known = captured[fixture.name];
    assert.ok(known, `unexpected fixture ${fixture.name}`);
    assert.deepEqual(
      {
        widthDots: fixture.width_dots,
        heightDots: fixture.height_dots,
        density: fixture.density,
        headerBytes: fixture.header_bytes,
        bitmapBytes: fixture.bitmap_bytes,
        trailerBytes: fixture.trailer_bytes,
        jobBytes: fixture.job_bytes,
        jobSha256: fixture.job_sha256,
        rasterSha256: fixture.raster_sha256,
      },
      known
    );

    const { raster, expectedJob } = await loadFixture(fixture.name);
    assert.equal(raster.length, known.bitmapBytes);
    assert.equal(expectedJob.length, known.jobBytes);
    assert.equal(sha256(raster), known.rasterSha256);
    assert.equal(sha256(expectedJob), known.jobSha256);
  }
});

for (const fixture of manifest.fixtures) {
  test(`production JS builds the captured ${fixture.name} SPP job byte-for-byte`, async () => {
    const { raster, expectedJob } = await loadFixture(fixture.name);

    // Captured rasters use the public authoring convention (1 = black).
    // Production must invert exactly once before building the binary-safe SPP job.
    const packedBytes = invertBits(raster);
    const job = buildJob({
      heightDots: fixture.height_dots,
      packedBytes,
      density: fixture.density,
    });

    assert.equal(job.header.length, fixture.header_bytes);
    assert.equal(job.payload.length, fixture.bitmap_bytes);
    assert.equal(job.trailer.length, fixture.trailer_bytes);
    assertBytesEqual(job.bytes, expectedJob, `${fixture.name} production job differs from capture`);
  });

}
