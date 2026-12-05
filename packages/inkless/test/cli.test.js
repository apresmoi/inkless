import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const bin = fileURLToPath(new URL("../bin/inkless.js", import.meta.url));
const card = fileURLToPath(new URL("../../../test/fixtures/labelnize/card.png", import.meta.url));
const cli = (...args) => run(process.execPath, [bin, ...args]);

test("preview writes the exact 1-bit PNG without a printer", async () => {
  const out = join(await mkdtemp(join(tmpdir(), "inkless-")), "p.png");
  const { stdout } = await cli("preview", card, "--out", out);
  assert.match(stdout, /PM290 384x104 dots/);
  assert.deepEqual([...(await readFile(out)).subarray(1, 4)], [0x50, 0x4e, 0x47]);
});

test("export-job writes printer bytes and sends nothing", async () => {
  const out = join(await mkdtemp(join(tmpdir(), "inkless-")), "job.bin");
  await cli("print", "hello\\nlabel", "--printer", "hp6", "--export-job", out);
  const job = await readFile(out);
  assert.equal(job[0], 0x64);
  assert.equal(job.at(-1), 0x9b);
});

test("bad options fail before anything happens", async () => {
  for (const args of [["print"], ["print", "x", "--bogus"], ["preview", "x", "--address", "1"], ["print", "x", "--printer", "hp7"], ["print", "x", "--size", "4x"], ["print", "x", "--width", "999"]]) {
    await assert.rejects(cli(...args), (e) => e.code === 1 && /inkless: /.test(e.stderr), args.join(" "));
  }
});

test("an empty artwork is refused, not printed", async () => {
  await assert.rejects(cli("print", " ", "--export-job", "/tmp/inkless/never.bin"), /almost empty/);
});
