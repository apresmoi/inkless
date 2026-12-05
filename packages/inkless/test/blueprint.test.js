import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStl, parseObj, makeBlueprint, demoModel, normalizeDesign } from "../src/core/index.js";
import { DEMO_MODELS } from "../src/core/blueprint/index.js";
import { area, inside } from "../src/core/blueprint/geometry.js";
import { renderPages } from "../src/node/design.js";

// A unit cube as OBJ quads (Y up), and the same cube as STL triangles (Z up).
const CUBE_OBJ = `v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1
f 1 2 3 4\nf 5 8 7 6\nf 1 5 6 2\nf 2 6 7 3\nf 3 7 8 4\nf 4 8 5 1\n`;
const cube = () => parseObj(CUBE_OBJ);

function binaryStl(positions) {
  const bytes = new Uint8Array(84 + (positions.length / 9) * 50), view = new DataView(bytes.buffer);
  view.setUint32(80, positions.length / 9, true);
  positions.forEach((v, i) => view.setFloat32(84 + Math.floor(i / 9) * 50 + 12 + (i % 9) * 4, v, true));
  return bytes;
}
function asciiStl(positions) {
  let out = "solid cube\n";
  for (let t = 0; t < positions.length; t += 9) {
    out += " facet normal 0 0 0\n  outer loop\n";
    for (let v = 0; v < 9; v += 3) out += `   vertex ${positions[t + v]} ${positions[t + v + 1]} ${positions[t + v + 2]}\n`;
    out += "  endloop\n endfacet\n";
  }
  return out + "endsolid cube\n";
}

/** Every number pair in path data. */
const pathPoints = (d) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

function assertFits(design) {
  for (const page of design.pages) {
    const width = design.size.widthMm, height = page.heightMm ?? design.size.heightMm;
    assert.ok(height >= 5 && height <= 500, `${page.id}: height ${height}`);
    for (const el of page.elements) {
      const where = `${page.id}/${el.id}`;
      assert.ok(el.x >= 0 && el.y >= 0 && el.x + el.w <= width + 1e-6 && el.y + el.h <= height + 1e-6, `${where} leaves the label`);
      if (el.type === "path") for (const [x, y] of pathPoints(el.d)) {
        assert.ok(x >= -0.01 && y >= -0.01 && x <= el.w + 0.01 && y <= el.h + 0.01, `${where}: point ${x},${y} outside its box`);
      }
    }
  }
}

test("STL binary and ASCII read back the same cube", () => {
  const { positions } = cube();
  assert.equal(positions.length, 12 * 9);
  assert.deepEqual(parseStl(binaryStl(positions)).positions, positions);
  assert.deepEqual(parseStl(new TextEncoder().encode(asciiStl(positions))).positions, positions);
  assert.deepEqual(parseStl(binaryStl(positions).buffer).positions, positions);
  assert.throws(() => parseStl(new TextEncoder().encode("solid empty\nendsolid\n")), /no complete triangles/);
});

test("OBJ fans polygons into triangles and turns Y up into Z up", () => {
  const mesh = parseObj("v 0 0 0\nv 2 0 0\nv 2 3 0\nv 0 3 0\nv 1 4 0\nf 1/1/1 2/2/2 3 5 -2\n");
  assert.equal(mesh.positions.length, 3 * 9);
  const zs = [...mesh.positions].filter((_, i) => i % 3 === 2);
  assert.equal(Math.max(...zs), 4, "OBJ y becomes z");
  assert.throws(() => parseObj("v 0 0 0\nf 1 2 3\n"), /missing vertex/);
});

test("slicing a cube gives squares of the real size", () => {
  const { parts } = makeBlueprint(cube(), { method: "stacked", fill: "outline", heightMm: 20, penMm: 1.2, layers: 2 });
  assert.deepEqual(parts.map((p) => p.id), ["C1", "C2"]);
  assert.deepEqual(parts.map((p) => p.plane.offsetMm), [5, 15]);
  for (const part of parts) {
    assert.equal(part.polygons.length, 1);
    const [ring] = part.polygons;
    assert.equal(ring.length, 4);
    assert.ok(Math.abs(area(ring) - 400) < 1e-3, `area ${area(ring)}`);
    for (const [x, y] of ring) assert.ok(Math.abs(Math.abs(x) - 10) < 1e-3 && Math.abs(Math.abs(y) - 10) < 1e-3);
  }
});

test("a slotted rocket locks two X pieces into two Y pieces", () => {
  const bp = makeBlueprint(demoModel("rocket"), { method: "slotted", fill: "ribs", heightMm: 120, penMm: 1.2 });
  assert.deepEqual(bp.parts.map((p) => p.id), ["A1", "A2", "B1", "B2"]);
  assert.deepEqual(bp.parts.map((p) => p.plane.axis), ["x", "x", "y", "y"]);
  for (const part of bp.parts) {
    assert.equal(part.slots.length, 2, `${part.id} slots`);
    for (const ring of part.polygons) assert.ok(ring.length >= 3);
    assert.ok(area(part.polygons[0]) > 100, `${part.id} outer ring runs counter-clockwise`);
    const fromTop = part.plane.axis === "x";
    for (const slot of part.slots) {
      assert.ok(Math.abs(slot.w - 1.4) < 1e-9, "slot = pen line + clearance");
      const cx = slot.x + slot.w / 2;
      assert.ok(!inside(part.polygons, [cx, slot.y + slot.h / 2]), `${part.id}: slot is cut out`);
      const below = fromTop ? slot.y - 0.5 : slot.y + slot.h + 0.5;
      assert.ok(inside(part.polygons, [cx, below]), `${part.id}: slot ends inside the piece`);
    }
  }
  for (const page of bp.design.pages) assert.match(page.elements.find((e) => e.id.endsWith("-piece")).d, /Z/, "outline is closed");
  const texts = bp.assembly.map((s) => s.text).join("\n");
  assert.match(texts, /Stand A1 and A2 upright/);
  assert.match(texts, /Slide B1 down onto A1 and A2/);
  assert.deepEqual(bp.assembly.map((s) => s.step), bp.assembly.map((_, i) => i + 1));
});

test("stacked layers cut along Z at even heights", () => {
  const bp = makeBlueprint(demoModel("rocket"), { method: "stacked", fill: "solid", heightMm: 100, penMm: 1.2, layers: 5 });
  const heights = [...new Set(bp.parts.map((p) => p.plane.offsetMm))];
  assert.deepEqual(heights, [10, 30, 50, 70, 90]);
  assert.ok(bp.parts.every((p) => p.plane.axis === "z" && p.id.startsWith("C")));
  assert.ok(bp.design.pages.some((page) => page.elements.some((e) => e.id.endsWith("-cross"))), "centre crosses");
});

test("every page fits its label on both printers", () => {
  for (const name of DEMO_MODELS) for (const printer of ["pm290", "hp6"]) for (const [method, fill] of [["slotted", "ribs"], ["stacked", "outline"], ["slotted", "solid"]]) {
    const { design } = makeBlueprint(demoModel(name), { method, fill, heightMm: 80, penMm: 1.2, printer });
    assert.equal(design.printer, printer);
    assertFits(design);
  }
});

test("a piece wider than one label is tiled with alignment marks", () => {
  const { design, assembly } = makeBlueprint(cube(), { method: "stacked", fill: "outline", heightMm: 100, penMm: 1.2, layers: 1 });
  assert.deepEqual(design.pages.map((p) => p.name), ["C1 1/3", "C1 2/3", "C1 3/3"], "100 mm across 45 mm wide labels");
  assert.ok(design.pages.every((p) => p.elements.some((e) => e.id.endsWith("-marks"))));
  assert.equal(design.pages.filter((p) => p.elements.some((e) => e.id.endsWith("-name"))).length, 1, "name printed once");
  assert.match(assembly[0].text, /line them up at the triangles/);
  assertFits(design);
  const hp6 = makeBlueprint(cube(), { method: "stacked", fill: "outline", heightMm: 60, penMm: 1.2, layers: 1, printer: "hp6" }).design;
  assert.equal(hp6.pages.length, 2 * 9, "60 x 60 mm on 33 x 6.8 mm label areas");
  assertFits(hp6);
});

test("the design survives normalizeDesign unchanged in size", () => {
  for (const printer of ["pm290", "hp6"]) {
    const { design } = makeBlueprint(demoModel("chair"), { method: "slotted", fill: "outline", heightMm: 60, penMm: 1.2, printer });
    const normal = normalizeDesign(design);
    assert.deepEqual(normal.size, design.size);
    assert.equal(normal.pages.length, design.pages.length);
    assert.deepEqual(normal.pages.map((p) => p.heightMm), design.pages.map((p) => p.heightMm));
  }
});

test("demo models are known by name", () => {
  for (const name of DEMO_MODELS) assert.ok(demoModel(name).positions.length >= 9 * 72, name);
  assert.throws(() => demoModel("teapot"), /unknown model/);
});

test("a blueprint label renders with ink", async () => {
  const { design } = makeBlueprint(demoModel("rocket"), { method: "slotted", fill: "ribs", heightMm: 80, penMm: 1.2 });
  const [page] = await renderPages({ ...design, pages: design.pages.slice(0, 1) });
  assert.equal(page.width, 384);
  assert.ok(page.ink > 1000, `ink ${page.ink}`);
});
