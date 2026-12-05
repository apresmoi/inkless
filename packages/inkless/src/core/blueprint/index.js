// @ts-check
// 3D model -> flat pieces a 3D pen can trace, laid out on labels. The known
// name is a sliceform: slotted cross sections that lock like an egg crate, or
// stacked layers. Files: mesh.js (input), slice.js (cutting), layout.js
// (labels), geometry.js (flat shapes), demos.js (built-in models).
import { DEMO_MODELS, demoModel } from "./demos.js";
import { layout } from "./layout.js";
import { fitHeight, parseObj, parseStl, shells } from "./mesh.js";
import { addSlots, family, planes } from "./slice.js";

export { DEMO_MODELS, demoModel, parseObj, parseStl };

/**
 * @typedef {{ positions: Float32Array }} Mesh  triangle soup, 9 floats per triangle, model units, Z up
 * @typedef {object} BlueprintSettings
 * @property {"slotted" | "stacked"} method  slotted: interlocking cross sections; stacked: parallel layers
 * @property {"outline" | "solid" | "ribs"} fill  how each piece is drawn for the pen
 * @property {number} heightMm   real height of the finished object
 * @property {number} penMm      pen line width, default 1.2
 * @property {number} [slicesX]  slotted: pieces across X (default 2)
 * @property {number} [slicesY]  slotted: pieces across Y (default 2)
 * @property {number} [layers]   stacked: number of layers (default 8)
 * @property {number} [ribSpacingMm]  default 8
 * @property {"pm290" | "hp6"} [printer]  default pm290
 *
 * Model frame: millimetres, scaled to heightMm along Z, centred on X and Y,
 * standing on z = 0 (`Blueprint.mesh` is the model in this frame). A piece
 * point [u, v] sits in 3D at: axis "x" -> (offsetMm, u, v); axis "y" ->
 * (u, offsetMm, v); axis "z" -> (u, v, offsetMm).
 *
 * @typedef {object} Part
 * @property {string} id        e.g. "A1"; printed in the middle of the piece. A: across X, B: across Y, C: layers
 * @property {string} name      e.g. "front-back section 1"
 * @property {number[][][]} polygons  outer ring then hole rings in mm, piece plane coordinates (v up), slots already cut out
 * @property {{ x: number, y: number, w: number, h: number }[]} slots  cut-outs in mm: x, y = lower-left corner (v up)
 * @property {{ axis: "x" | "y" | "z", offsetMm: number }} plane  where it sits in the object
 *
 * @typedef {object} Blueprint
 * @property {Part[]} parts
 * @property {import("../design/schema.js").Design} design  one or more labels per part; big parts are tiled with alignment marks
 * @property {{ step: number, text: string, parts: string[] }[]} assembly
 * @property {Mesh} mesh  the model scaled into the parts' frame, for a 3D view
 */

const DEFAULTS = { method: "slotted", fill: "outline", heightMm: 120, penMm: 1.2, slicesX: 2, slicesY: 2, layers: 8, ribSpacingMm: 8, printer: "pm290" };
const count = (n, fallback) => Math.min(40, Math.max(1, Math.round(Number(n) || fallback)));

/** "A1", "A1 and A2", "A1, A2 and A3" */
const list = (ids) => (ids.length < 2 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`);
const mm = (n) => `${Math.round(n)} mm`;

/** @param {Mesh} mesh @param {BlueprintSettings} settings @returns {Blueprint} */
export function makeBlueprint(mesh, settings) {
  const s = { ...DEFAULTS, ...settings };
  if (!(s.heightMm > 0) || !(s.penMm > 0) || !(s.ribSpacingMm > 0)) throw new Error("blueprint: height, pen line and rib spacing must be above zero");
  Object.assign(s, {
    method: s.method === "stacked" ? "stacked" : "slotted",
    printer: s.printer === "hp6" ? "hp6" : "pm290",
    slicesX: count(s.slicesX, 2), slicesY: count(s.slicesY, 2), layers: count(s.layers, 8),
  });
  const scaled = fitHeight(mesh, s.heightMm);
  const solids = shells(scaled.positions);
  const lo = [0, 1, 2].map((a) => Math.min(...solids.map((x) => x.min[a]))), hi = [0, 1, 2].map((a) => Math.max(...solids.map((x) => x.max[a])));
  const steps = [];
  const add = (text, parts) => steps.push({ text, parts });
  let pieces;

  if (s.method === "slotted") {
    const xs = family(solids, "x", planes(lo[0], hi[0], s.slicesX), "A", (i) => `front-back section ${i + 1}`, s.penMm);
    const ys = family(solids, "y", planes(lo[1], hi[1], s.slicesY), "B", (i) => `left-right section ${i + 1}`, s.penMm);
    const joints = addSlots(xs, ys, s.penMm);
    pieces = [...xs.map((part) => ({ part, hint: part.slots.length ? "slots at top" : "", cross: false })),
      ...ys.map((part) => ({ part, hint: part.slots.length ? "slots at base" : "", cross: false }))];
    const standing = xs.filter((p) => p.slots.length).map((p) => p.id);
    const gap = s.slicesX > 1 ? `, ${mm((hi[0] - lo[0]) / (s.slicesX + 1))} apart` : "";
    if (standing.length) add(`Stand ${list(standing)} upright with the slots facing up${gap}.`, standing);
    for (const y of ys) {
      const onto = joints.filter((j) => j.y === y.id).map((j) => j.x);
      if (onto.length) add(`Slide ${y.id} down onto ${list([...new Set(onto)])} so the slots lock.`, [y.id, ...new Set(onto)]);
    }
    const loose = [...xs, ...ys].filter((p) => !p.slots.length).map((p) => p.id);
    if (loose.length) add(`${list(loose)} ${loose.length > 1 ? "cross" : "crosses"} no other piece: hold ${loose.length > 1 ? "them" : "it"} in place using the 3D view and weld with the pen.`, loose);
    add("Weld each joint with a dot from the pen so the model stays rigid.", []);
  } else {
    const gap = s.heightMm / s.layers;
    const cs = family(solids, "z", Array.from({ length: s.layers }, (_, i) => (i + 0.5) * gap), "C", (i) => `layer ${i + 1}`, s.penMm);
    pieces = cs.map((part) => ({ part, hint: `${part.name.split(",")[0]} at ${mm(part.plane.offsetMm)}`, cross: true }));
    const layers = [...new Set(cs.map((p) => p.plane.offsetMm))].map((z) => cs.filter((p) => p.plane.offsetMm === z).map((p) => p.id));
    layers.forEach((ids, i) => add(i === 0
      ? `Lay ${list(ids)} flat: the bottom layer.`
      : `Hold ${list(ids)} ${mm(gap)} above the layer below, centre crosses in line, and join them with short pen posts.`, ids));
  }

  if (!pieces.length) throw new Error("blueprint: no piece is thicker than the pen line; try a bigger height or other slices");
  const { design, tiled } = layout(pieces, s);
  const intro = [
    tiled.length && { text: `${list(tiled)} ${tiled.length > 1 ? "span" : "spans"} several labels: line them up at the triangles, tip to tip.`, parts: tiled },
    { text: "Trace each piece with the pen, let it cool and peel it off.", parts: pieces.map((p) => p.part.id) },
  ].filter(Boolean);
  const assembly = [...intro, ...steps].map((step, i) => ({ ...step, step: i + 1 }));
  return { parts: pieces.map((p) => p.part), design, assembly, mesh: scaled };
}
