import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { findFormat, saveFormat, savedFormats } from "../src/node/formats.js";
import { startConsoleServer } from "../src/node/console/server.js";
import * as napi from "@napi-rs/canvas";
import {
  listFormats, getFormat, fillFormat, refillDesign, formatFromDesign, validateFormat, placeholders, retargetDesign,
  FORM_FACTORS,
} from "../src/core/formats/index.js";
import { encodeShare, decodeShare, shareLink, readShareHash, designFromJson } from "../src/core/formats/share.js";
import { renderDesign } from "../src/core/design/render.js";

const kit = { createCanvas: napi.createCanvas, loadImage: napi.loadImage, Path2D: napi.Path2D };
const allText = (design) => JSON.stringify(design.pages.flatMap((p) => p.elements.map((el) => el.text ?? el.value ?? "")));

test("the library has a dozen or more valid formats, an HP6-C tape among them, and every form factor", () => {
  const formats = listFormats();
  assert.ok(formats.length >= 12);
  assert.equal(new Set(formats.map((f) => f.id)).size, formats.length);
  assert.ok(formats.some((f) => f.printers[0] === "hp6" && f.formFactor === "tape"));
  for (const factor of FORM_FACTORS) assert.ok(listFormats({ formFactor: factor }).length, factor);
  for (const f of formats) {
    assert.deepEqual(validateFormat(f), f);
    assert.ok(f.fields.length, f.id);
    assert.doesNotMatch(JSON.stringify(f).toLowerCase(), /spice|paprika|jar\b/);
  }
  assert.ok(listFormats({ printer: "hp6" }).every((f) => f.printers.includes("hp6")));
});

test("every format fills, leaves no placeholder, and prints ink inside the label on every printer it lists", async () => {
  for (const f of listFormats()) {
    for (const printer of f.printers) {
      const design = fillFormat(f, {}, { printer });
      assert.equal(design.printer, printer);
      assert.doesNotMatch(allText(design), /\{\{/, `${f.id} on ${printer}`);
      const [page] = await renderDesign(design, kit);
      assert.ok(page.ink > 400, `${f.id} on ${printer} has ink`);
      if (printer === "hp6") assert.deepEqual([page.width, page.height], [288, 96]);
      for (const el of design.pages[0].elements) {
        if (el.rotation) continue;
        assert.ok(el.x >= -0.01 && el.y >= -0.01 && el.x + el.w <= design.size.widthMm + 0.01 && el.y + el.h <= design.size.heightMm + 0.01, `${f.id} ${el.id} on ${printer}`);
      }
    }
  }
});

test("fill uses the values given, examples for the rest, and refuses unknown fields and printers", () => {
  const f = getFormat("parts-bin");
  const design = fillFormat(f, { name: "M4 NUTS", link: "https://x.test/m4" });
  const els = Object.fromEntries(design.pages[0].elements.map((el) => [el.id, el]));
  assert.equal(els.name.text, "M4 NUTS");
  assert.equal(els.name.template, "{{name}}");
  assert.equal(els.bin.text, "07");
  assert.equal(els.link.value, "https://x.test/m4");
  assert.equal(design.format.id, "parts-bin");
  assert.equal(design.format.values.name, "M4 NUTS");
  assert.throws(() => fillFormat(f, { nmae: "x" }), /no field "nmae"/);
  assert.throws(() => fillFormat(f, {}, { printer: "hp6" }), /does not fit the HP6-C/);
  const wifi = fillFormat(getFormat("wifi-qr"), { network: "Shed", password: "pw" });
  assert.equal(wifi.pages[0].elements.find((el) => el.type === "qr").value, "WIFI:T:WPA;S:Shed;P:pw;;");
});

test("a tape format moves between printers and back", () => {
  const f = getFormat("file-folder");
  const tape = fillFormat(f, { title: "INVOICES" }, { printer: "hp6" });
  assert.deepEqual(tape.size, { widthMm: 36, heightMm: 12 });
  assert.equal(tape.pages[0].elements.find((el) => el.id === "title").text, "INVOICES");
  const roll = retargetDesign(tape, "pm290").design;
  assert.equal(roll.size.widthMm, 48);
  assert.equal(roll.format.id, "file-folder");
});

test("refill keeps the layout and lets a hand edit win", () => {
  const filled = fillFormat(getFormat("cable-flag"));
  const moved = { ...filled, pages: [{ ...filled.pages[0], elements: filled.pages[0].elements.map((el) => (el.id === "name-a" ? { ...el, x: 2, text: "SWITCH" } : el)) }] };
  const next = refillDesign(moved, { name: "NAS" });
  const byId = Object.fromEntries(next.pages[0].elements.map((el) => [el.id, el]));
  assert.equal(byId["name-b"].text, "NAS");
  assert.equal(byId["name-a"].text, "SWITCH");
  assert.equal(byId["name-a"].x, 2);
  assert.equal(byId["name-a"].template, undefined);
  assert.equal(next.format.values.name, "NAS");
});

test("a tweaked design saves as a new format with its fields, and fills again", () => {
  const filled = refillDesign(fillFormat(getFormat("parts-bin")), { name: "WASHERS" });
  const page = filled.pages[0];
  const tweaked = { ...filled, pages: [{ ...page, elements: [...page.elements.filter((el) => el.id !== "link"), { id: "batch", type: "text", x: 34, y: 20, w: 12, h: 4, text: "LOT {{batch}}" }] }] };
  const format = formatFromDesign(tweaked, { name: "Parts bin" });
  assert.equal(format.id, "my-parts-bin");
  assert.equal(format.saved, true);
  assert.deepEqual(format.fields.map((f) => f.key), ["name", "detail", "bin", "shelf", "batch"]);
  assert.equal(format.fields[0].example, "WASHERS");
  assert.equal(format.fields[0].label, "Part");
  assert.deepEqual(placeholders(format.design), ["name", "detail", "bin", "shelf", "batch"]);
  assert.ok(format.design.pages[0].elements.every((el) => el.template === undefined));
  assert.equal(format.design.format, undefined);
  assert.equal(format.formFactor, "wide");
  const again = fillFormat(format, { batch: "42" });
  assert.match(allText(again), /LOT 42/);
  assert.match(allText(again), /WASHERS/);
});

test("validation explains what is wrong", () => {
  const good = getFormat("asset-tag");
  assert.throws(() => validateFormat({ ...good, id: "Bad Id" }), /id must be/);
  assert.throws(() => validateFormat({ ...good, fields: good.fields.slice(1) }), /\{\{owner\}\} has no field/);
  assert.throws(() => validateFormat({ ...good, fields: [...good.fields, { key: "extra", label: "x", example: "" }] }), /extra is not used/);
  assert.throws(() => validateFormat({ ...good, printers: ["hp6"] }), /first printer/);
  assert.throws(() => validateFormat({ ...good, formFactor: "blob" }), /formFactor/);
});

test("a share link carries a design in the hash and comes back the same", async () => {
  const design = fillFormat(getFormat("storage-box"), { contents: "Winter coats\nBoots" });
  const link = await shareLink(design, "https://example.com/inkless/");
  assert.match(link, /^https:\/\/example\.com\/inkless\/label\/#d=[A-Za-z0-9_-]+$/);
  assert.ok(link.length < JSON.stringify(design).length);
  const { design: packed } = readShareHash(new URL(link).hash);
  assert.deepEqual(await decodeShare(packed), design);
  assert.deepEqual(readShareHash("#format=wifi-qr&printer=pm290"), { format: "wifi-qr", printer: "pm290" });
  await assert.rejects(decodeShare((await encodeShare(design)).slice(0, 20)), /does not hold a label/);
});

test("links an assistant writes by hand: plain JSON or just words", () => {
  const design = { version: 1, printer: "hp6", pages: [{ elements: [{ type: "text", text: "Basil & mint", x: 2, y: 2, w: 32, h: 8 }] }] };
  const link = `https://inkless.sh/label/#j=${encodeURIComponent(JSON.stringify(design))}`;
  const asked = readShareHash(new URL(link).hash);
  assert.deepEqual(designFromJson(asked.json), design);
  assert.deepEqual(readShareHash("#text=M3%20SCREWS%0A12%20MM&printer=hp6"), { text: "M3 SCREWS\n12 MM", printer: "hp6" });
  assert.throws(() => designFromJson("{\"version\":1,"), /not valid JSON/);
  assert.throws(() => designFromJson("{\"version\":1}"), /needs pages/);
});

// Saved formats, the console server and the CLI, each in a throwaway home folder.

const home = () => mkdtemp(join(tmpdir(), "inkless-home-"));
const bin = fileURLToPath(new URL("../bin/inkless.js", import.meta.url));
const run = promisify(execFile);

test("saved formats live in their folder, never replace a built-in, and are found by id", async () => {
  const dir = join(await home(), "formats");
  const mine = formatFromDesign(fillFormat(getFormat("asset-tag")), { name: "Lab kit" });
  await saveFormat(mine, dir);
  assert.deepEqual((await savedFormats(dir)).map((f) => f.id), ["lab-kit"]);
  assert.equal((await findFormat("lab-kit", dir)).name, "Lab kit");
  assert.equal((await findFormat("asset-tag", dir)).saved, undefined);
  await assert.rejects(saveFormat({ ...mine, id: "asset-tag" }, dir), /built-in/);
  await assert.rejects(findFormat("nope", dir), /no format "nope"/);
  await writeFile(join(dir, "broken.json"), "{");
  assert.equal((await savedFormats(dir)).length, 1);
});

test("the console server lists formats, saves one, and wakes a waiting agent", async () => {
  const dir = await home();
  const server = await startConsoleServer({ port: 0, dir: join(dir, "state"), formatsDir: join(dir, "formats"), staticDir: null, print: async () => "", check: async () => "" });
  const api = (method, path, body) => new Promise((resolve, reject) => {
    const payload = body && JSON.stringify(body);
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers: payload ? { "content-type": "application/json" } : {} }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null }));
    });
    req.on("error", reject);
    req.end(payload);
  });
  try {
    const listed = (await api("GET", "/api/formats")).body.formats;
    assert.equal(listed.length, listFormats().length);
    const { rev } = (await api("GET", "/api/state")).body;
    const waiting = api("GET", `/api/wait?since=${rev}&until=any&timeout=5`);
    const format = formatFromDesign(fillFormat(getFormat("name-badge")), { name: "Speaker badge" });
    const saved = await api("POST", "/api/formats", { format });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.format.id, "speaker-badge");
    const woke = (await waiting).body;
    assert.equal(woke.event, "changed");
    assert.match(woke.messages.at(-1).text, /Saved the format "Speaker badge"/);
    assert.equal((await api("GET", "/api/formats")).body.formats.at(-1).id, "speaker-badge");
    assert.equal((await api("POST", "/api/formats", { format: { ...format, id: "Bad" } })).status, 400);

    // "Send to agent" from the console: the design, then a human message, ends a wait --until any
    const { rev: before } = (await api("GET", "/api/state")).body;
    const agent = api("GET", `/api/wait?since=${before + 1}&until=any&timeout=5`);
    await api("PUT", "/api/design", { design: fillFormat(getFormat("parts-bin"), { name: "M5 NUTS" }), from: "human" });
    await api("POST", "/api/messages", { from: "human", text: "Here is the label" });
    const handed = (await agent).body;
    assert.equal(handed.messages.at(-1).text, "Here is the label");
    assert.equal(handed.design.format.values.name, "M5 NUTS");
  } finally {
    await server.close();
  }
});

test("the CLI lists, shows, fills, saves and links formats", async () => {
  const HOME = await home();
  const cli = (...args) => run(process.execPath, [bin, ...args], { env: { ...process.env, HOME, INKLESS_SITE: "https://example.com/ink" } });
  const list = (await cli("formats")).stdout;
  for (const f of listFormats()) assert.match(list, new RegExp(`^${f.id} `, "m"));
  assert.doesNotMatch((await cli("formats", "--printer", "hp6")).stdout, /^parts-bin /m);
  assert.match((await cli("formats", "show", "cable-flag")).stdout, /fields:\n {2}name/);
  assert.equal(JSON.parse((await cli("formats", "show", "cable-flag", "--json")).stdout).id, "cable-flag");

  const out = join(HOME, "p.png");
  assert.match((await cli("preview", "--format", "cable-flag", "--set", "name=NAS", "--set", "detail=LAN\\nport 4", "--out", out)).stdout, /HP6-C 288x96 dots/);
  assert.deepEqual([...(await readFile(out)).subarray(1, 4)], [0x50, 0x4e, 0x47]);
  assert.match((await cli("preview", "--format", "file-folder", "--printer", "hp6", "--out", out)).stdout, /HP6-C 288x96/);
  await assert.rejects(cli("preview", "--format", "parts-bin", "--set", "nmae=x"), /no field "nmae"/);
  await assert.rejects(cli("preview", "--format", "parts-bin", "--printer", "hp6"), /does not fit/);
  await assert.rejects(cli("preview", "--set", "a=b", "x"), /add --format/);

  const designFile = join(HOME, "d.json");
  await writeFile(designFile, JSON.stringify(fillFormat(getFormat("freezer-date"), { contents: "Chili" })));
  assert.match((await cli("formats", "save", designFile, "--name", "Batch cook")).stdout, /saved batch-cook with fields contents, detail, frozen, use_by/);
  assert.match((await cli("formats")).stdout, /^batch-cook .* saved/m);
  assert.match((await cli("preview", "--format", "batch-cook", "--out", out)).stdout, /PM290/);

  const link = (await cli("console", "link", "--format", "wifi-qr", "--set", "network=Shed")).stdout.trim();
  assert.match(link, /^https:\/\/example\.com\/ink\/label\/#d=/);
  const design = await decodeShare(readShareHash(new URL(link).hash).design);
  assert.match(design.pages[0].elements.find((el) => el.type === "qr").value, /S:Shed;/);
});

test("Wi-Fi QR values are escaped so special characters still scan", async () => {
  const { fillText } = await import("../src/core/formats/index.js");
  assert.equal(fillText("WIFI:T:WPA;S:{{network}};P:{{password}};;", { network: "Home, 5G", password: 'a;b:c"d\\e' }),
    'WIFI:T:WPA;S:Home\\, 5G;P:a\\;b\\:c\\"d\\\\e;;');
  assert.equal(fillText("Hello {{name}};", { name: "a;b" }), "Hello a;b;");
});
