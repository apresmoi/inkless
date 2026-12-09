import { test } from "node:test";
import assert from "node:assert/strict";
import { buildModel, decodeBuild, encodeBuild, loadBuilder, makeBlueprint, normalizeBuild, SHAPE_KINDS } from "../src/core/blueprint/index.js";
import { area, shrink } from "../src/core/blueprint/geometry.js";

const wasm = await loadBuilder();
/** Volume of a closed triangle soup. */
const volume = (p) => {
  let v = 0;
  for (let t = 0; t < p.length; t += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = p.subarray(t, t + 9);
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
};
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

test("shapes add, cut and keep in list order", () => {
  const box = { kind: "box", size: [40, 40, 20] };
  near(volume(buildModel(wasm, { shapes: [box] }).positions), 32000, 1, "box");
  const holed = buildModel(wasm, { shapes: [box, { kind: "cylinder", d: 10, h: 40, op: "cut", at: [0, 0, -10] }] });
  near(volume(holed.positions), 32000 - Math.PI * 25 * 20, 20, "box minus a through hole");
  const kept = buildModel(wasm, { shapes: [box, { kind: "box", size: [10, 10, 10], op: "keep", at: [20, 20, 0] }] });
  near(volume(kept.positions), 5 * 5 * 10, 1, "keep leaves only the overlap");
  assert.deepEqual(kept.sizeMm.map(Math.round), [5, 5, 10]);
});

test("extrude one way or both, twisted and tapered; revolve part way; mirror", () => {
  const rect = { shape: "rect", size: [10, 10] };
  const up = buildModel(wasm, { shapes: [{ kind: "extrude", profile: rect, h: 20 }] });
  near(volume(up.positions), 2000, 1, "straight extrude");
  const centred = buildModel(wasm, { shapes: [{ kind: "extrude", profile: rect, h: 20, from: "center" }, { kind: "box", size: [30, 30, 30], op: "keep" }] });
  near(volume(centred.positions), 1000, 1, "a centred extrude reaches half its height above the plane");
  const point = buildModel(wasm, { shapes: [{ kind: "extrude", profile: rect, h: 30, scale: 0 }] });
  near(volume(point.positions), 1000, 1, "scale 0 makes a pyramid");
  const twisted = buildModel(wasm, { shapes: [{ kind: "extrude", profile: rect, h: 20, twist: 90 }] });
  near(volume(twisted.positions), 2000, 80, "a twist keeps about the volume (its sides are flat facets)");
  const ring = { kind: "revolve", profile: { shape: "rect", size: [4, 10] }, at: [0, 0, 0] };
  // A 4 x 10 rect centred on the axis: the half at x > 0 turns into a 2 mm radius cylinder.
  near(volume(buildModel(wasm, { shapes: [ring] }).positions), Math.PI * 4 * 10, 3, "revolve uses the positive side");
  near(volume(buildModel(wasm, { shapes: [{ ...ring, angle: 180 }] }).positions), Math.PI * 4 * 10 / 2, 2, "half a turn");
  const torus = buildModel(wasm, { shapes: [{ kind: "revolve", profile: { shape: "circle", d: 10 }, r: 20 }] });
  assert.deepEqual(torus.sizeMm.map(Math.round), [50, 50, 10], "a circle 20 mm out makes a ring standing on the ground");
  near(volume(torus.positions), 2 * Math.PI ** 2 * 20 * 25, 40, "ring volume");
  const pair = buildModel(wasm, { shapes: [{ kind: "box", size: [10, 10, 10], at: [20, 0, 0], mirror: ["x"] }] });
  assert.deepEqual(pair.sizeMm.map(Math.round), [50, 10, 10]);
});

test("any JSON builds: unknown shapes drop, numbers clamp, a model with nothing left says why", () => {
  const doc = normalizeBuild({ shapes: [{ kind: "teapot" }, { kind: "box", size: [-5, "x", 1e9], op: "smash" }] });
  assert.equal(doc.shapes.length, 1);
  assert.deepEqual(doc.shapes[0].size, [0.1, 20, 2000]);
  assert.equal(doc.shapes[0].op, "add");
  assert.throws(() => buildModel(wasm, { shapes: [] }), /add a shape first/);
  assert.throws(() => buildModel(wasm, { shapes: [{ kind: "box", size: [5, 5, 5] }, { kind: "box", size: [9, 9, 9], op: "cut", at: [0, 0, -1] }] }), /nothing is left/);
});

test("shrink moves every side in, grows holes, and drops what is too thin", () => {
  const [square] = shrink([[[0, 0], [10, 0], [10, 10], [0, 10]], [[3, 3], [3, 7], [7, 7], [7, 3]]], 1);
  near(area(square[0]), 64, 1e-6, "outer ring");
  near(-area(square[1]), 36 - (4 - Math.PI), 0.1, "the hole grows with round corners");
  assert.equal(shrink([[[0, 0], [10, 0], [10, 1], [0, 1]]], 0.6).length, 0);
});

test("panels: a box is six flat panels on an inner frame, every seam numbered on both sides", () => {
  const model = buildModel(wasm, { shapes: [{ kind: "box", size: [60, 40, 30] }] });
  const bp = makeBlueprint(model, { method: "panels", fill: "ribs", sizeMm: 60, penMm: 1.2 });
  const panels = bp.parts.filter((p) => p.id.startsWith("P")), frame = bp.parts.filter((p) => /^[AB]/.test(p.id));
  assert.equal(panels.length, 6);
  assert.deepEqual(panels.map((p) => Math.round(Math.abs(area(p.polygons[0])))).sort((a, b) => a - b), [1200, 1200, 1800, 1800, 2400, 2400]);
  const seams = new Map();
  for (const p of panels) for (const n of p.notes) seams.set(n.text, (seams.get(n.text) ?? 0) + 1);
  assert.equal(seams.size, 12, "a box has 12 edges");
  for (const [n, times] of seams) assert.equal(times, 2, `seam ${n}`);
  // The frame sits a pen line inside: a front-back section is 40 x 30 less 1.2 mm on each side.
  assert.ok(frame.length >= 4);
  const a = frame.find((p) => p.id === "A1");
  const xs = a.polygons[0].map((q) => q[0]), ys = a.polygons[0].map((q) => q[1]);
  near(Math.max(...xs) - Math.min(...xs), 40 - 2.4, 0.01, "frame width");
  near(Math.max(...ys) - Math.min(...ys), 30 - 2.4, 0.01, "frame height");
  assert.match(bp.assembly.map((s) => s.text).join("\n"), /Weld P1 onto the frame/);
});

test("panels: a hole through a face keeps the face whole and turns the hole wall into one bent strip", () => {
  const model = buildModel(wasm, { shapes: [{ kind: "box", size: [60, 40, 30] }, { kind: "cylinder", d: 16, h: 40, op: "cut", at: [0, 0, -5] }] });
  const bp = makeBlueprint(model, { method: "panels", fill: "outline", sizeMm: 60, penMm: 1.2 });
  const panels = bp.parts.filter((p) => p.id.startsWith("P"));
  assert.equal(panels.length, 7, "6 faces and the hole's wall");
  assert.equal(panels.filter((p) => p.polygons.length === 2).length, 2, "top and bottom keep their hole");
  assert.match(bp.assembly.map((s) => s.text).join("\n"), /bend P\d to its curve/i);
});

test("panels: thin plates, stepped trays, and thin-walled caps drop edge strips and duplicate back faces", () => {
  // Single 2 mm flat plate -> 1 surface panel, no side edges, no back duplicate, no inner frame.
  const plate = buildModel(wasm, { shapes: [{ kind: "box", size: [40, 30, 2] }] });
  const bpPlate = makeBlueprint(plate, { method: "panels", sizeMm: 40, penMm: 1.2, label: "roll" });
  assert.deepEqual(bpPlate.parts.map((p) => p.id), ["P1"]);
  assert.equal(bpPlate.design.pages.length, 1);
  near(Math.abs(area(bpPlate.parts[0].polygons[0])), 1200, 1, "plate keeps full 40x30 face");
  assert.doesNotMatch(bpPlate.assembly.map((s) => s.text).join("\n"), /onto the frame|Weld each joint/);

  // Recessed 2.4 mm plate (like a blade tray) -> 2 unsplit panels: solid base (P1) and angled rim (P2).
  const tray = buildModel(wasm, {
    shapes: [
      { kind: "box", size: [44.5, 44, 2.4] },
      { kind: "box", size: [43.4, 22.4, 2], op: "cut", at: [0, -4, 1.2], turn: [0, 0, 60] },
    ],
  });
  const bpTray = makeBlueprint(tray, { method: "panels", sizeMm: 44.5, penMm: 1.2, label: "roll" });
  assert.deepEqual(bpTray.parts.map((p) => p.id), ["P1", "P2"]);
  assert.deepEqual(bpTray.design.pages.flatMap((p) => p.parts.map((x) => x.id)).sort(), ["P1", "P2"], "both base and rotated-cutout rim align flat without splitting");
  assert.ok(Math.abs(area(bpTray.parts[0].polygons[0])) > Math.abs(area(bpTray.parts[1].polygons[0])), "solid base is P1");

  // Thin-walled hollow cap with a top slot -> 5 outer panels (top deck with slot + 4 skirts), paired seams, no frame.
  const cap = buildModel(wasm, {
    shapes: [
      { kind: "box", size: [89, 89, 13.8] },
      { kind: "box", size: [83.8, 83.8, 13], op: "cut", at: [0, 0, -1] },
      { kind: "box", size: [62, 3, 6], op: "cut", at: [0, -8, 10] },
    ],
  });
  const bpCap = makeBlueprint(cap, { method: "panels", sizeMm: 89, penMm: 1.2, label: "roll" });
  assert.deepEqual(bpCap.parts.map((p) => p.id), ["P1", "P2", "P3", "P4", "P5"]);
  assert.equal(bpCap.parts[0].polygons.length, 2, "top deck keeps its slot hole");
  const seams = new Map();
  for (const p of bpCap.parts) for (const n of p.notes) seams.set(n.text, (seams.get(n.text) ?? 0) + 1);
  assert.equal(seams.size, 8, "top-to-skirt (4) + skirt corners (4)");
  for (const [n, times] of seams) assert.equal(times, 2, `seam ${n} appears on both panels`);

  // Tiny solid where every face is thin falls back to keeping all faces rather than failing.
  const tiny = buildModel(wasm, { shapes: [{ kind: "box", size: [4, 4, 4] }] });
  const bpTiny = makeBlueprint(tiny, { method: "panels", sizeMm: 4, penMm: 1.2, label: "roll" });
  assert.equal(bpTiny.parts.filter((p) => p.id.startsWith("P")).length, 6);
});

test("groups scope cuts to their own children and leave siblings untouched", () => {
  assert.ok(SHAPE_KINDS.includes("group"));
  // Sibling box at x=0..20 (centered at [10,0,0], size 20x20x20 => vol 8000).
  // Group has a box at [30,0,0] (size 20x20x20 => vol 8000) and a huge cut box covering x=-50..50
  // that cuts half of the group's box (x=20..30) and completely overlaps the sibling.
  // Because the cut is inside the group, the sibling stays intact (8000) and the group keeps its right half (4000).
  const model = buildModel(wasm, {
    shapes: [
      { kind: "box", size: [20, 20, 20], at: [10, 0, 0] },
      {
        kind: "group",
        shapes: [
          { kind: "box", size: [20, 20, 20], at: [30, 0, 0] },
          { kind: "box", size: [60, 40, 40], op: "cut", at: [0, 0, -5] },
        ],
      },
    ],
  });
  near(volume(model.positions), 8000 + 4000, 1, "group cut does not affect sibling");
});

test("group at, turn, and mirror transform all children together", () => {
  // Two 10x10x10 boxes stacked along X inside a group: x in [-5, 15], y in [-5, 5], z in [0, 10] (size 20x10x10).
  const children = [
    { kind: "box", size: [10, 10, 10], at: [0, 0, 0] },
    { kind: "box", size: [10, 10, 10], at: [10, 0, 0] },
  ];
  // Rotate 90 deg around Z -> size becomes 10x20x10, then translate by [20, 0, 0] and mirror across X.
  // After rotate+translate, X spans [15, 25]; mirrored across X adds [-25, -15] -> total X span is 50.
  const model = buildModel(wasm, {
    shapes: [{ kind: "group", shapes: children, turn: [0, 0, 90], at: [20, 0, 0], mirror: ["x"] }],
  });
  assert.deepEqual(model.sizeMm.map(Math.round), [50, 20, 10]);
  near(volume(model.positions), 4000, 1, "two mirrored groups of two 10mm cubes");
});

test("a group with op cut subtracts its combined geometry from earlier shapes", () => {
  // Base 40x40x20 box (vol 32000). Cut group has two non-overlapping 10x10x20 boxes (vol 2000 each = 4000).
  const model = buildModel(wasm, {
    shapes: [
      { kind: "box", size: [40, 40, 20] },
      {
        kind: "group",
        op: "cut",
        shapes: [
          { kind: "box", size: [10, 10, 20], at: [-10, 0, 0] },
          { kind: "box", size: [10, 10, 20], at: [10, 0, 0] },
        ],
      },
    ],
  });
  near(volume(model.positions), 32000 - 4000, 1, "cut group removes both child boxes");
});

test("hidden omits a shape or entire group cleanly", () => {
  const model = buildModel(wasm, {
    shapes: [
      { kind: "box", size: [20, 20, 20] },
      { kind: "box", size: [10, 10, 40], op: "cut", hidden: true },
      {
        kind: "group",
        hidden: true,
        shapes: [{ kind: "box", size: [50, 50, 50], at: [100, 0, 0] }],
      },
      {
        kind: "group",
        shapes: [{ kind: "box", size: [10, 10, 10], hidden: true }],
      },
    ],
  });
  near(volume(model.positions), 8000, 1, "hidden cut, hidden group, and all-hidden group are skipped");
  assert.deepEqual(model.sizeMm.map(Math.round), [20, 20, 20]);
  assert.throws(() => buildModel(wasm, { shapes: [{ kind: "box", size: [10, 10, 10], hidden: true }] }), /nothing is left/);
});

test("nested groups work, id and hidden normalize, and runaway nesting depth is clamped", () => {
  const nested = buildModel(wasm, {
    shapes: [
      {
        kind: "group",
        id: "outer",
        at: [10, 0, 0],
        shapes: [
          {
            kind: "group",
            id: "inner",
            at: [0, 5, 0],
            shapes: [{ kind: "box", size: [10, 10, 10] }],
          },
        ],
      },
      { kind: "box", size: [10, 10, 10], at: [0, 0, 0] },
    ],
  });
  // Box 1 centered at [10, 5, 5], Box 2 centered at [0, 0, 5] -> X: [-5, 15] (20), Y: [-5, 10] (15), Z: [0, 10] (10)
  assert.deepEqual(nested.sizeMm.map(Math.round), [20, 15, 10]);

  const longId = "a".repeat(60);
  const norm = normalizeBuild({
    shapes: [
      { kind: "box", id: longId, hidden: false, size: [10, 10, 10] },
      { kind: "box", id: "b2", hidden: true, size: [10, 10, 10] },
    ],
  });
  assert.equal(norm.shapes[0].id, "a".repeat(40));
  assert.equal("hidden" in norm.shapes[0], false);
  assert.equal(norm.shapes[1].id, "b2");
  assert.equal(norm.shapes[1].hidden, true);

  // Build 25 nested groups with a box at the bottom; normalizeBuild must clamp at depth 12 without throwing.
  let deep = { kind: "box", size: [10, 10, 10] };
  for (let i = 0; i < 25; i++) deep = { kind: "group", shapes: [deep] };
  const clamped = normalizeBuild({ shapes: [deep] });
  const maxDepth = (shapes, d = 0) => shapes.reduce((m, s) => Math.max(m, s.kind === "group" ? maxDepth(s.shapes, d + 1) : d), d);
  assert.equal(maxDepth(clamped.shapes), 12);
});

test("encodeBuild and decodeBuild compress model URLs cleanly and still accept legacy JSON", () => {
  const complex = {
    shapes: [
      {
        kind: "group",
        name: "Harness",
        shapes: [
          { kind: "box", name: "Cap", size: [89, 89, 13.8] },
          { kind: "box", name: "Cavity", size: [83.8, 83.8, 13], op: "cut", at: [0, 0, -1] },
          { kind: "cylinder", name: "Pin", d: 6, top: 4, h: 12, sides: 24, at: [10, -5, 2], turn: [0, 90, 0], mirror: ["x"] },
        ],
      },
      { kind: "extrude", name: "Star", profile: { shape: "star", d: 20, points: 5, inner: 0.4 }, h: 8, from: "center", twist: 30, scale: 0.8 },
      { kind: "revolve", name: "Ring", profile: { shape: "points", points: [[0, 0], [5, 0], [5, 10], [0, 10]] }, r: 12, angle: 180, hidden: true },
    ],
  };
  const token = encodeBuild(complex);
  assert.match(token, /^1\.[A-Za-z0-9_-]+$/, "URL-safe without percent encoding");
  const rawLen = encodeURIComponent(JSON.stringify(normalizeBuild(complex))).length;
  assert.ok(token.length < rawLen / 2, `compressed ${token.length} should be under half of raw ${rawLen}`);
  assert.deepEqual(decodeBuild(token), normalizeBuild(complex));
  assert.deepEqual(decodeBuild(JSON.stringify(complex)), normalizeBuild(complex), "legacy raw JSON still decodes");
  assert.equal(decodeBuild("1.!!!bad!!!"), null);
  assert.equal(decodeBuild("garbage"), null);
  assert.equal(decodeBuild(""), null);
});
