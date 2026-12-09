import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDesign } from "../src/core/index.js";
import { parseStl, parseObj, makeBlueprint, demoModel } from "../src/core/blueprint/index.js";
import { DEMO_MODELS, LABELS, loadModel } from "../src/core/blueprint/index.js";
import { area, inside } from "../src/core/blueprint/geometry.js";
import { fitSize } from "../src/core/blueprint/mesh.js";
import { renderPages } from "../src/node/design.js";

// A unit cube as OBJ quads (Y up).
const CUBE_OBJ = `v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1
f 1 2 3 4\nf 5 8 7 6\nf 1 5 6 2\nf 2 6 7 3\nf 3 7 8 4\nf 4 8 5 1\n`;
const cube = () => parseObj(CUBE_OBJ);
const METHODS = ["slotted", "stacked", "radial", "unfold"];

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

/** A GLB holding one indexed triangle mesh (glTF is Y up). */
function glb(positions, indices) {
  const pos = new Float32Array(positions), idx = new Uint16Array(indices), pad = (n) => (n + 3) & ~3;
  const bin = pad(pos.byteLength + idx.byteLength);
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }], buffers: [{ byteLength: bin }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5123, count: idx.length, type: "SCALAR" },
    ],
  };
  const text = new TextEncoder().encode(JSON.stringify(json).padEnd(pad(JSON.stringify(json).length)));
  const out = new Uint8Array(28 + text.length + bin), view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true);
  view.setUint32(12, text.length, true); view.setUint32(16, 0x4e4f534a, true); out.set(text, 20);
  view.setUint32(20 + text.length, bin, true); view.setUint32(24 + text.length, 0x004e4942, true);
  out.set(new Uint8Array(pos.buffer), 28 + text.length);
  out.set(new Uint8Array(idx.buffer), 28 + text.length + pos.byteLength);
  return out;
}
const CUBE_CORNERS = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
const CUBE_TRIS = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];

/** A MagicaVoxel file with one model. */
function vox(size, voxels) {
  const chunk = (id, content, children = new Uint8Array()) => {
    const out = new Uint8Array(12 + content.length + children.length), view = new DataView(out.buffer);
    out.set(new TextEncoder().encode(id));
    view.setUint32(4, content.length, true); view.setUint32(8, children.length, true);
    out.set(content, 12); out.set(children, 12 + content.length);
    return out;
  };
  const ints = (...n) => new Uint8Array(Uint32Array.from(n).buffer);
  const xyzi = new Uint8Array([...ints(voxels.length), ...voxels.flatMap((v) => [...v, 1])]);
  return new Uint8Array([...new TextEncoder().encode("VOX "), ...ints(150), ...chunk("MAIN", new Uint8Array(), new Uint8Array([...chunk("SIZE", ints(...size)), ...chunk("XYZI", xyzi)]))]);
}

/** Width, depth and height of a mesh. */
function extent({ positions: p }) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  p.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
  return hi.map((v, a) => Math.round((v - lo[a]) * 1000) / 1000);
}

/** Every number pair in path data. */
const r2 = (n) => Math.round(n * 100) / 100;
const pathPoints = (d) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

function assertFits(design) {
  for (const page of design.pages) {
    const width = design.size.widthMm, height = page.heightMm ?? design.size.heightMm;
    assert.ok(height >= 5 && height <= 500, `${page.id}: height ${height}`);
    for (const el of page.elements) {
      const where = `${page.id}/${el.id}`;
      assert.ok(el.x >= -1e-6 && el.y >= -1e-6 && el.x + el.w <= width + 1e-6 && el.y + el.h <= height + 1e-6, `${where} leaves the label`);
      if (el.type === "path") for (const [x, y] of pathPoints(el.d)) {
        assert.ok(x >= -0.01 && y >= -0.01 && x <= el.w + 0.01 && y <= el.h + 0.01, `${where}: point ${x},${y} outside its box`);
      }
    }
  }
}

/** Packed pieces never touch: their boxes keep clear of each other. */
function assertPacked(design) {
  for (const page of design.pages) {
    const boxes = page.parts;
    assert.ok(boxes.length >= 1, `${page.id}: lists its pieces`);
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
      const apart = a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6 || b.y + b.h <= a.y + 1e-6;
      assert.ok(apart, `${page.id}: ${a.id} overlaps ${b.id}`);
    }));
  }
}

/** Slots are cut out of the piece and end inside it. */
function assertSlots(part) {
  for (const { from, to, w } of part.slots) {
    assert.ok(Math.abs(w - 1.4) < 1e-9, "slot = pen line + clearance");
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]), d = [(to[0] - from[0]) / len, (to[1] - from[1]) / len];
    assert.ok(!inside(part.polygons, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), `${part.id}: slot is cut out`);
    assert.ok(inside(part.polygons, [to[0] + d[0] * 0.5, to[1] + d[1] * 0.5]), `${part.id}: slot ends inside the piece`);
  }
}

test("STL binary and ASCII read back the same cube", () => {
  const { positions } = cube();
  assert.equal(positions.length, 12 * 9);
  const binary = parseStl(binaryStl(positions)).positions;
  assert.equal(binary.length, positions.length);
  assert.deepEqual(extent({ positions: binary }), [60, 60, 60]);
  assert.deepEqual(parseStl(new TextEncoder().encode(asciiStl(positions))).positions, binary);
  assert.deepEqual(parseStl(binaryStl(positions).buffer).positions, binary);
  assert.throws(() => parseStl(new TextEncoder().encode("solid empty\nendsolid\n")));
});

test("OBJ fans polygons into triangles and turns Y up into Z up", () => {
  const mesh = parseObj("v 0 0 0\nv 2 0 0\nv 2 3 0\nv 0 3 0\nv 1 4 0\nf 1/1/1 2/2/2 3 5 4\n");
  assert.equal(mesh.positions.length, 3 * 9);
  const [, , h] = extent(mesh), [w] = [...extent(mesh)].sort((a, b) => b - a);
  assert.equal(h, w, "OBJ y (the long side) becomes z");
  assert.throws(() => parseObj("v 0 0 0\nf 1 2 3\n"), /no complete triangles/);
});

test("every model format loads as a closed cube", () => {
  const files = {
    "cube.obj": CUBE_OBJ,
    "cube.stl": binaryStl(cube().positions),
    "cube.glb": glb(CUBE_CORNERS, CUBE_TRIS),
    "cube.gltf": (() => {
      const bin = glb(CUBE_CORNERS, CUBE_TRIS), jsonLength = new DataView(bin.buffer).getUint32(12, true);
      const json = JSON.parse(new TextDecoder().decode(bin.subarray(20, 20 + jsonLength)));
      json.buffers[0].uri = `data:application/octet-stream;base64,${Buffer.from(bin.subarray(28 + jsonLength)).toString("base64")}`;
      return JSON.stringify(json);
    })(),
    "cube.vox": vox([2, 2, 2], [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]]),
  };
  for (const [name, data] of Object.entries(files)) {
    const mesh = loadModel(name, data);
    assert.deepEqual(extent(fitSize(mesh, 10, "largest")), [10, 10, 10], name);
    const { parts } = makeBlueprint(mesh, { method: "stacked", fill: "outline", sizeMm: 20, penMm: 1.2, layers: 1 });
    assert.ok(Math.abs(area(parts[0].polygons[0]) - 400) < 1e-2, `${name}: a 20 mm square layer`);
  }
  assert.throws(() => loadModel("model.ply", "ply"), /not a model file/);
  const external = JSON.parse(files["cube.gltf"]);
  external.buffers[0].uri = "cube.bin";
  assert.throws(() => loadModel("cube.gltf", JSON.stringify(external)), /save the model as \.glb/);
});

test("size sets the largest side or the height", () => {
  const dims = (settings) => makeBlueprint(demoModel("duck"), { method: "stacked", fill: "outline", penMm: 1.2, ...settings }).sizeMm.map(Math.round);
  assert.equal(Math.max(...dims({ sizeMm: 200 })), 200);
  assert.equal(dims({ sizeMm: 50, sizeBy: "height" })[2], 50);
  assert.equal(dims({ heightMm: 80 })[2], 80, "heightMm still works");
});

test("slicing a cube gives squares of the real size", () => {
  const { parts } = makeBlueprint(cube(), { method: "stacked", fill: "outline", sizeMm: 20, penMm: 1.2, layers: 2 });
  assert.deepEqual(parts.map((p) => p.id), ["C1", "C2"]);
  assert.deepEqual(parts.map((p) => p.frame.origin[2]), [5, 15]);
  for (const part of parts) {
    assert.equal(part.polygons.length, 1);
    const [ring] = part.polygons;
    assert.equal(ring.length, 4);
    assert.ok(Math.abs(area(ring) - 400) < 1e-3, `area ${area(ring)}`);
    for (const [x, y] of ring) assert.ok(Math.abs(Math.abs(x) - 10) < 1e-3 && Math.abs(Math.abs(y) - 10) < 1e-3);
  }
});

test("a slotted rocket locks two X pieces into two Y pieces", () => {
  const bp = makeBlueprint(demoModel("rocket"), { method: "slotted", fill: "ribs", sizeMm: 120, penMm: 1.2 });
  assert.deepEqual(bp.parts.map((p) => p.id), ["A1", "A2", "B1", "B2"]);
  assert.deepEqual(bp.parts.map((p) => p.frame.u), [[0, 1, 0], [0, 1, 0], [1, 0, 0], [1, 0, 0]]);
  for (const part of bp.parts) {
    assert.equal(part.slots.length, 2, `${part.id} slots`);
    assert.ok(area(part.polygons[0]) > 100, `${part.id} outer ring runs counter-clockwise`);
    // X pieces open at the top, Y pieces at the bottom.
    for (const { from, to } of part.slots) assert.equal(from[1] > to[1], part.id.startsWith("A"));
    assertSlots(part);
  }
  for (const page of bp.design.pages) assert.match(page.elements.find((e) => e.id.endsWith("-piece")).d, /Z/, "outline is closed");
  const texts = bp.assembly.map((s) => s.text).join("\n");
  assert.match(texts, /Stand A1 and A2 upright/);
  assert.match(texts, /Slide B1 down onto A1 and A2/);
  assert.deepEqual(bp.assembly.map((s) => s.step), bp.assembly.map((_, i) => i + 1));
});

test("stacked layers cut along Z at even heights", () => {
  const bp = makeBlueprint(demoModel("rocket"), { method: "stacked", fill: "solid", sizeMm: 100, penMm: 1.2, layers: 5 });
  assert.deepEqual([...new Set(bp.parts.map((p) => p.frame.origin[2]))], [10, 30, 50, 70, 90]);
  assert.ok(bp.parts.every((p) => p.id.startsWith("C")));
  assert.ok(bp.design.pages.some((page) => page.elements.some((e) => e.id.endsWith("-cross"))), "centre crosses");
});

test("radial fins stand around the centre and lock into level rings", () => {
  const bp = makeBlueprint(demoModel("vase"), { method: "radial", fill: "outline", sizeMm: 120, penMm: 1.2, fins: 6, rings: 2 });
  const fins = bp.parts.filter((p) => p.id.startsWith("F")), rings = bp.parts.filter((p) => p.id.startsWith("R"));
  assert.equal(fins.length, 6);
  assert.equal(rings.length, 2);
  fins.forEach((fin, i) => {
    assert.ok(Math.abs(Math.atan2(fin.frame.u[1], fin.frame.u[0]) - Math.atan2(Math.sin(i * Math.PI / 3), Math.cos(i * Math.PI / 3))) < 1e-9, "fins go around evenly");
    assert.ok(fin.polygons.flat().every(([u]) => u >= 1.2 - 1e-6), `${fin.id} stays a pen line off the axis`);
    assert.equal(fin.slots.length, 2, `${fin.id} takes both rings`);
    for (const { from, to } of fin.slots) assert.ok(from[0] < to[0], "fin slots open toward the centre");
  });
  for (const ring of rings) {
    assert.equal(ring.slots.length, 6, `${ring.id} holds every fin`);
    for (const { from, to } of ring.slots) assert.ok(Math.hypot(...from) > Math.hypot(...to), "ring slots open outward");
  }
  for (const part of bp.parts) {
    assert.ok(part.polygons.every((ring) => ring.length >= 3), `${part.id} rings are closed shapes`);
    assertSlots(part);
  }
  const texts = bp.assembly.map((s) => s.text).join("\n");
  assert.match(texts, /Hold R1 \d+ mm up and R2 \d+ mm up/);
  assert.match(texts, /Slide F1 in toward the centre so its slots take R1 and R2/);
});

/** Do two flat triangles overlap by more than a hair? */
function overlap(a, b) {
  for (const tri of [a, b]) for (let i = 0; i < 3; i++) {
    const p = tri[i], q = tri[(i + 1) % 3], n = [q[1] - p[1], p[0] - q[0]], l = Math.hypot(...n);
    const pa = a.map(([x, y]) => (x * n[0] + y * n[1]) / l), pb = b.map(([x, y]) => (x * n[0] + y * n[1]) / l);
    if (Math.max(...pa) <= Math.min(...pb) + 0.01 || Math.max(...pb) <= Math.min(...pa) + 0.01) return false;
  }
  return true;
}

test("unfold makes flat nets with numbered edges in matching pairs", () => {
  for (const name of ["duck", "chair"]) {
    const bp = makeBlueprint(demoModel(name), { method: "unfold", fill: "outline", sizeMm: 120, penMm: 1.2, faces: 60, label: "48x48" });
    const faces = bp.parts.reduce((sum, p) => sum + p.faces.length, 0);
    assert.ok(faces >= 50 && faces <= 64, `${name}: about 60 faces, got ${faces}`);
    const seen = new Map();
    for (const part of bp.parts) {
      assert.match(part.id, /^N\d+$/);
      for (const note of part.notes) seen.set(note.text, (seen.get(note.text) ?? 0) + 1);
      // Each flat face keeps its real side lengths.
      part.faces.forEach((tri, k) => {
        const corner = (i) => Array.from(part.surface.subarray(k * 9 + i * 3, k * 9 + i * 3 + 3));
        for (let i = 0; i < 3; i++) {
          const a = corner(i), b = corner((i + 1) % 3), flat = Math.hypot(tri[(i + 1) % 3][0] - tri[i][0], tri[(i + 1) % 3][1] - tri[i][1]);
          assert.ok(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) - flat) < 1e-3, `${part.id}: face ${k} side ${i}`);
        }
      });
      for (let i = 0; i < part.faces.length; i++) for (let j = i + 1; j < part.faces.length; j++) {
        assert.ok(!overlap(part.faces[i], part.faces[j]), `${name} ${part.id}: faces ${i} and ${j} overlap`);
      }
      assert.ok(part.folds.length === part.valleys.length);
    }
    assert.ok(seen.size > 3, "some edges are cut");
    for (const [n, times] of seen) assert.equal(times, 2, `${name}: edge ${n} appears on two sides`);
    assert.deepEqual([...seen.keys()].map(Number).sort((a, b) => a - b), Array.from({ length: seen.size }, (_, i) => i + 1));
    const texts = bp.assembly.map((s) => s.text).join("\n");
    assert.match(texts, /solid lines make a ridge, dashed lines a valley/);
    if (bp.parts.length > 1) assert.match(texts, /Join N2 to N1: weld edges? \d/);
    assertFits(bp.design);
  }
});

test("every page fits its label for every method and label", () => {
  for (const name of DEMO_MODELS) for (const label of Object.keys(LABELS)) for (const [method, fill] of [["slotted", "ribs"], ["stacked", "outline"], ["radial", "solid"], ["unfold", "outline"]]) {
    if (method === "unfold" && name !== "duck") continue;
    const { design } = makeBlueprint(demoModel(name), { method, fill, sizeMm: 80, penMm: 1.2, label });
    assert.equal(design.printer, LABELS[label].printer);
    assert.equal(design.size.widthMm, LABELS[label].width);
    assertFits(design);
  }
});

test("a big duck tiles over 48 x 48 labels, a small one fits whole pieces", () => {
  for (const method of METHODS) {
    const big = makeBlueprint(demoModel("duck"), { method, fill: "outline", sizeMm: 200, penMm: 1.2, label: "48x48" });
    const small = makeBlueprint(demoModel("duck"), { method, fill: "outline", sizeMm: 40, penMm: 1.2, label: "48x48" });
    for (const { design } of [big, small]) {
      assert.deepEqual(design.size, { widthMm: 48, heightMm: 48 });
      assert.ok(design.pages.every((p) => p.heightMm === undefined), `${method}: every label is 48 mm`);
      assertFits(design);
    }
    assert.ok(small.design.pages.length <= small.parts.length, `${method}: 40 mm duck, at most one label per piece`);
    assertPacked(small.design);
    assert.ok(!small.design.pages.some((p) => p.elements.some((e) => e.id.endsWith("-marks"))), `${method}: no cut marks`);
    if (method !== "unfold") assert.ok(big.design.pages.length > big.parts.length, `${method}: 200 mm duck pieces span several labels`);
    assert.ok(big.design.pages.length > small.design.pages.length, `${method}: more labels when bigger`);
  }
});

test("a piece wider than one label is tiled with alignment marks", () => {
  const { design, assembly } = makeBlueprint(cube(), { method: "stacked", fill: "outline", sizeMm: 100, penMm: 1.2, layers: 1, join: "cut" });
  assert.deepEqual(design.pages.map((p) => p.name), ["C1 1/3, C1 2/3, C1 3/3"], "100 mm across 45 mm wide tiles, packed down one roll label");
  const els = design.pages.flatMap((p) => p.elements);
  assert.equal(els.filter((e) => e.id.endsWith("-marks")).length, 3);
  assert.equal(els.filter((e) => e.id.endsWith("-name")).length, 1, "name printed once");
  assertPacked(design);
  assert.match(assembly[0].text, /line them up at the triangles/);
  assertFits(design);
  const hp6 = makeBlueprint(cube(), { method: "stacked", fill: "outline", sizeMm: 60, penMm: 1.2, layers: 1, printer: "hp6", join: "cut" }).design;
  assert.equal(hp6.pages.length, 2 * 9, "60 x 60 mm on 33 x 6.8 mm label areas");
  assertFits(hp6);
});

test("small pieces share a label wherever there is room, on every label size", () => {
  for (const label of Object.keys(LABELS)) {
    const small = label === "hp6" ? { method: "stacked", sizeMm: 10, penMm: 0.6 } : { method: "slotted", sizeMm: label === "a4" ? 100 : 40, penMm: 1.2, slicesX: 4, slicesY: 4 };
    const bp = makeBlueprint(demoModel("chair"), { fill: "outline", ...small, label });
    assert.ok(bp.design.pages.length < bp.parts.length, `${label}: ${bp.parts.length} pieces on ${bp.design.pages.length} labels`);
    assertFits(bp.design);
    assertPacked(bp.design);
    const placed = bp.design.pages.flatMap((p) => p.parts.map((x) => x.id)).sort();
    assert.deepEqual(placed, bp.parts.map((p) => p.id).sort(), `${label}: every piece once`);
  }
  const a4 = makeBlueprint(demoModel("chair"), { method: "slotted", fill: "outline", sizeMm: 100, penMm: 1.2, slicesX: 4, slicesY: 4, label: "a4" });
  assert.equal(a4.design.pages.length, 1, "eight chair sections fit one A4 page");
});

test("A4 keeps a 10 mm margin by default, and the margin is a setting", () => {
  const inside = (design, m) => design.pages.every((p) => p.elements.every((e) => e.x >= m - 1e-6 && e.y >= m - 1e-6
    && e.x + e.w <= design.size.widthMm - m + 1e-6 && e.y + e.h <= (p.heightMm ?? design.size.heightMm) - m + 1e-6));
  const opts = { method: "slotted", fill: "outline", sizeMm: 100, penMm: 1.2, slicesX: 4, slicesY: 4, label: "a4" };
  const a4 = makeBlueprint(demoModel("chair"), opts);
  assert.equal(a4.design.blueprint.marginMm, 10);
  assert.ok(inside(a4.design, 10), "nothing within 10 mm of the edge");
  const wide = makeBlueprint(demoModel("chair"), { ...opts, marginMm: 25 });
  assert.ok(inside(wide.design, 25), "a 25 mm margin is kept");
  assert.equal(makeBlueprint(demoModel("chair"), { ...opts, label: "roll" }).design.blueprint.marginMm, 1.5);
  assert.equal(makeBlueprint(demoModel("chair"), { ...opts, marginMm: 500 }).design.blueprint.marginMm, 52, "capped so the label keeps room");
});

test("butted labels print to their touching edges, count the blank paper as piece, and match lines run across", () => {
  const { design, assembly } = makeBlueprint(cube(), { method: "stacked", fill: "outline", sizeMm: 90, penMm: 1.2, layers: 1 });
  assert.equal(design.pages.length, 2, "90 mm fits two butted 48 mm prints with 5.5 mm of blank paper between them");
  const [left, right] = design.pages.map((p) => Object.fromEntries(p.elements.map((e) => [e.id.slice(p.id.length + 1), e])));
  assert.equal(r2(left.piece.x + left.piece.w), 48, "the left label prints to its right edge");
  assert.equal(right.piece.x, 0, "the right label prints from its left edge");
  assert.equal(r2(left.piece.w + 5.5 + right.piece.w), 90, "the blank paper between them is part of the piece");
  assert.ok(!left.marks && !right.marks, "no dashed line to cut");
  // Every match line leaving the left label comes back on the right one: straight across, or 5.5 mm on for a diagonal.
  const edgeYs = (el, x) => pathPoints(el.d).filter(([px]) => Math.abs(px - x) < 0.02).map(([, y]) => r2(y + el.y));
  const out = edgeYs(left.match, left.match.w), back = edgeYs(right.match, 0);
  assert.ok(out.length >= 4);
  for (const y of out) assert.ok(back.some((b) => Math.abs(b - y) < 0.02 || Math.abs(b - y - 5.5) < 0.02), `match line at ${y} continues`);
  assert.match(assembly[0].text, /paper edge to paper edge/);
  assertFits(design);
  const hp6 = makeBlueprint(cube(), { method: "stacked", fill: "outline", sizeMm: 60, penMm: 1.2, layers: 1, printer: "hp6" }).design;
  assert.ok(hp6.pages.length < 2 * 9, `butted HP6-C labels need fewer than cut ones (${hp6.pages.length})`);
  assertFits(hp6);
});

test("the design survives normalizeDesign unchanged in size", () => {
  for (const label of Object.keys(LABELS)) {
    const { design } = makeBlueprint(demoModel("chair"), { method: "slotted", fill: "outline", sizeMm: 60, penMm: 1.2, label });
    const normal = normalizeDesign(design);
    assert.deepEqual(normal.size, design.size);
    assert.equal(normal.pages.length, design.pages.length);
    assert.deepEqual(normal.pages.map((p) => p.heightMm), design.pages.map((p) => p.heightMm));
  }
});

test("demo models are known by name", () => {
  for (const name of DEMO_MODELS) assert.ok(demoModel(name).positions.length >= 9 * 72, name);
  assert.throws(() => demoModel("teapot"), /unknown model/);
  assert.throws(() => makeBlueprint(demoModel("duck"), { method: "folded", fill: "outline", penMm: 1.2 }), /unknown method/);
});

test("a 50k triangle model slices in well under a second", () => {
  const N = 158, pts = [];
  const at = (i, j) => {
    const th = (Math.PI * i) / N, ph = (2 * Math.PI * j) / N, r = 10 + Math.sin(3 * ph) * Math.sin(2 * th) * 2;
    return [r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th) * 1.4];
  };
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) pts.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
  const mesh = { positions: Float32Array.from(pts) };
  for (const method of ["slotted", "stacked", "radial"]) {
    const start = performance.now();
    makeBlueprint(mesh, { method, fill: "ribs", sizeMm: 150, penMm: 1.2 });
    assert.ok(performance.now() - start < 700, `${method}: ${Math.round(performance.now() - start)} ms`);
  }
});

test("a blueprint label renders with ink", async () => {
  const { design } = makeBlueprint(demoModel("rocket"), { method: "slotted", fill: "ribs", sizeMm: 80, penMm: 1.2 });
  const [page] = await renderPages({ ...design, pages: design.pages.slice(0, 1) });
  assert.equal(page.width, 384);
  assert.ok(page.ink > 1000, `ink ${page.ink}`);
});
