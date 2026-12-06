import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, mkdtemp, writeFile, copyFile } from "node:fs/promises";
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

test("--feed sets the PM290's blank paper after the label", async () => {
  const dir = await mkdtemp(join(tmpdir(), "inkless-"));
  const size = async (...feed) => {
    await cli("print", "hello", "--printer", "pm290", "--export-job", join(dir, "j.bin"), ...feed);
    return Number((await readFile(join(dir, "j.bin"), "latin1")).match(/^SIZE 54\.0 mm,([\d.]+) mm/)[1]);
  };
  const plain = await size(), none = await size("--feed", "0"), more = await size("--feed", "20");
  assert.equal(plain - none, 12, "12 mm by default");
  assert.equal(more - none, 20);
  await assert.rejects(cli("print", "hello", "--feed", "99", "--export-job", join(dir, "j.bin")), /0 to 50 mm/);
});

test("bad options fail before anything happens", async () => {
  for (const args of [["print"], ["print", "x", "--bogus"], ["preview", "x", "--address", "1"], ["print", "x", "--printer", "hp7"], ["print", "x", "--size", "4x"], ["print", "x", "--width", "999"]]) {
    await assert.rejects(cli(...args), (e) => e.code === 1 && /inkless: /.test(e.stderr), args.join(" "));
  }
});

test("an empty artwork is refused, not printed", async () => {
  await assert.rejects(cli("print", " ", "--export-job", "/tmp/inkless/never.bin"), /almost empty/);
});

const designJson = JSON.stringify({
  version: 1,
  printer: "pm290",
  size: { widthMm: 48, heightMm: 20 },
  pages: [
    { id: "a", elements: [{ type: "text", x: 2, y: 2, w: 44, h: 10, text: "ONE", weight: 700 }, { type: "qr", x: 2, y: 12, w: 7, h: 7, value: "x" }] },
    { id: "b", elements: [{ type: "text", x: 2, y: 2, w: 44, h: 10, text: "TWO", weight: 700 }] },
  ],
});

async function workDir() {
  const dir = await mkdtemp(join(tmpdir(), "inkless-"));
  await writeFile(join(dir, "design.json"), designJson);
  return dir;
}

test("a design file previews as one PNG per page and exports one job", async () => {
  const dir = await workDir();
  const { stdout } = await cli("preview", join(dir, "design.json"), "--out", join(dir, "p.png"));
  assert.match(stdout, /PM290 384x160 dots/);
  for (const n of [1, 2]) assert.deepEqual([...(await readFile(join(dir, `p-${n}.png`))).subarray(1, 4)], [0x50, 0x4e, 0x47]);
  await assert.rejects(cli("print", join(dir, "design.json"), "--export-job", join(dir, "j.bin")), /one label/);
});

test("image elements may name a file next to the design", async () => {
  const dir = await workDir();
  await copyFile(card, join(dir, "card.png"));
  const design = { version: 1, printer: "pm290", size: { widthMm: 48, heightMm: 13 }, pages: [{ id: "a", elements: [{ type: "image", src: "card.png", x: 0, y: 0, w: 48, h: 13 }] }] };
  await writeFile(join(dir, "img.json"), JSON.stringify(design));
  const { stdout } = await cli("preview", join(dir, "img.json"), "--out", join(dir, "i.png"));
  assert.match(stdout, /384x104 dots/);
});

test("console show, say, get and stop work against a background server", async () => {
  const dir = await workDir();
  const env = { ...process.env, HOME: dir };
  const hcli = (...args) => run(process.execPath, [bin, ...args], { env });
  try {
    const shown = await hcli("console", "show", join(dir, "design.json"), "--no-open", "--port", "0");
    assert.match(shown.stdout, /console started: http:\/\/127\.0\.0\.1:\d+/);
    await hcli("console", "say", "looks good?");
    const got = JSON.parse((await hcli("console", "get")).stdout);
    assert.equal(got.pages.length, 2);
    await assert.rejects(hcli("console", "wait", "--timeout", "1"), (e) => e.code === 2);
    const port = JSON.parse(await readFile(join(dir, ".inkless", "console.json"), "utf8")).port;
    await fetch(`http://127.0.0.1:${port}/api/approve`, { method: "POST", body: JSON.stringify({ print: false }) });
    const waited = JSON.parse((await hcli("console", "wait", "--timeout", "5")).stdout);
    assert.equal(waited.event, "approved");
    assert.equal(waited.design.pages.length, 2);
    assert.equal(waited.messages[0].text, "looks good?");
  } finally {
    await hcli("console", "stop").catch(() => {});
  }
  await assert.rejects(hcli("console", "get"), /no console is running/);
});

test("the blueprint command needs a model and turns a demo into a design", async () => {
  const dir = await workDir();
  await assert.rejects(cli("blueprint"), /needs a model file/);
  const out = join(dir, "bp.json");
  const { stdout } = await cli("blueprint", "--demo", "rocket", "--out", out, "--preview", join(dir, "png"));
  assert.match(stdout, /pieces on \d+ labels/);
  assert.equal(JSON.parse(await readFile(out, "utf8")).version, 1);
});

test("skill install copies the skill and uninstall removes it", async () => {
  const dir = await workDir();
  await cli("skill", "install", "--dest", join(dir, "skills"));
  assert.match(await readFile(join(dir, "skills", "inkless", "SKILL.md"), "utf8"), /^name: inkless$/m);
  await cli("skill", "uninstall", "--dest", join(dir, "skills"));
  await assert.rejects(readFile(join(dir, "skills", "inkless", "SKILL.md")));
});

test("help lists every command", async () => {
  const { stdout } = await cli("help");
  for (const word of ["console show", "console say", "console wait", "console get", "console stop", "blueprint", "skill install"]) assert.ok(stdout.includes(word), word);
  assert.ok(!stdout.includes("\u2014"));
});

test("paired devices map to supported printers by name", async () => {
  const { supportedPrinters } = await import("../src/node/cli.js");
  const found = supportedPrinters([
    { name: "HP6-C", address: "03:02:f9:5e:d3:23" },
    { name: "AirPods", address: "38:ec:0d:57:be:9f" },
    { name: "PM290", address: "82:a7:35:02:f3:e2" },
  ]);
  assert.deepEqual(found.map((p) => [p.printer.id, p.address]), [["hp6", "03:02:f9:5e:d3:23"], ["pm290", "82:a7:35:02:f3:e2"]]);
});
