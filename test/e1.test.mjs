// Run with: node --test test/e1.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { jieliAuthResponse } from "../site/src/lib/jl-auth.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const { vectors } = JSON.parse(readFileSync(path.join(here, "e1-vectors.json"), "utf8"));

function bytesFromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function hexFromBytes(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

test(`jieliAuthResponse reproduces all ${vectors.length} vendor-verified E1 vectors`, async (t) => {
  assert.equal(vectors.length, 24);
  for (const { in: inputHex, out: expectedHex } of vectors) {
    await t.test(inputHex, () => {
      const result = jieliAuthResponse(bytesFromHex(inputHex));
      assert.equal(hexFromBytes(result), expectedHex);
    });
  }
});
