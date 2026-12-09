// @ts-check
// 3D model -> flat pieces a 3D pen can trace, laid out on labels. Methods:
// slotted cross sections that lock like an egg crate (a sliceform), stacked
// layers, radial fins held by rings, and unfold (papercraft nets). Files:
// mesh.js (input), slice.js (cutting), methods.js (the cross section methods),
// remesh.js and unfold.js (nets), layout.js (labels), geometry.js (flat
// shapes), demos.js (built-in models).
import { DEMO_MODELS, demoModel } from "./demos.js";
import { LABELS, layout } from "./layout.js";
import { MODEL_TYPES, fitSize, loadModel, parseObj, parseStl, shells } from "./mesh.js";
import { list, radial, slotted, stacked } from "./methods.js";
import { panels } from "./panels.js";
import { unfold } from "./unfold.js";

export { DEMO_MODELS, LABELS, MODEL_TYPES, demoModel, loadModel, parseObj, parseStl };
export { PROFILE_SHAPES, SHAPE_KINDS, SHAPE_OPS, buildModel, loadBuilder, normalizeBuild } from "./build.js";
export { decodeBuild, encodeBuild } from "./codec.js";

/**
 * @typedef {{ positions: Float32Array }} Mesh  triangle soup, 9 floats per triangle, model units, Z up
 * @typedef {"roll" | "48x48" | "48x30" | "hp6" | "a4"} LabelId  PM290 roll (any length) or fixed labels; hp6 is 36 x 12 mm; a4 is JD-166 208 x 297 mm
 * @typedef {object} BlueprintSettings
 * @property {"slotted" | "stacked" | "radial" | "unfold" | "panels"} method
 *   slotted: interlocking cross sections; stacked: level layers; radial: fins
 *   around the centre held by rings; unfold: papercraft nets of a simplified model;
 *   panels: the surface's own faces welded over an inner frame of slotted supports (slicesX, slicesY)
 * @property {"outline" | "solid" | "ribs"} fill  how each piece is drawn for the pen (unfold nets have no ribs)
 * @property {number} [sizeMm]     real size of the finished object, default 120
 * @property {"largest" | "height"} [sizeBy]  sizeMm is its largest side (default) or its height
 * @property {number} [heightMm]   same as sizeMm with sizeBy "height"
 * @property {number} penMm        pen line width, default 1.2
 * @property {LabelId} [label]     default roll, hp6 for hp6, or a4 for jd166
 * @property {"pm290" | "hp6" | "jd166"} [printer]  only picks the label when label is not set
 * @property {number} [marginMm]  clear paper around the pieces on each label; default 10 on A4, 1.5 on the rest
 * @property {"edge" | "cut"} [join]  how labels of a split piece meet: edge (default) butts the paper edges, counting
 *   the blank paper as part of the piece, with match lines across; cut trims along a dashed line. Edge needs the roll.
 * @property {number} [slicesX]  slotted: pieces across X (default 2)
 * @property {number} [slicesY]  slotted: pieces across Y (default 2)
 * @property {number} [layers]   stacked: number of layers (default 8)
 * @property {number} [fins]     radial: fins around the centre (default 6)
 * @property {number} [rings]    radial: level rings that hold the fins (default 2)
 * @property {number} [faces]    unfold: faces of the simplified model; 0 or unset picks enough that faces fit the labels
 * @property {number} [ribSpacingMm]  default 8
 *
 * Model frame: millimetres, centred on X and Y, standing on z = 0
 * (`Blueprint.mesh` is the model in this frame). A flat piece lies in its
 * `frame`: point [u, v] sits at origin + u * frame.u + v * frame.v.
 *
 * @typedef {{ origin: number[], u: number[], v: number[] }} Frame
 * @typedef {{ from: number[], to: number[], w: number }} Slot  a cut-out w wide from `from` on the edge to `to` inside
 * @typedef {object} Part
 * @property {string} id        e.g. "A1"; printed in the middle of the piece. A: across X, B: across Y, C: layers, F: fins, R: rings, N: nets, P: panels
 * @property {string} name      e.g. "front-back section 1"
 * @property {number[][][]} polygons  outer ring then hole rings in mm, piece coordinates (v up), slots already cut out
 * @property {Slot[]} slots
 * @property {Frame} [frame]    where a flat piece sits in the model (all methods but unfold)
 * @property {Float32Array} [surface]  unfold and panels: the piece's faces on the model, as a triangle soup
 * @property {number[][][]} [faces]    unfold: the net's faces laid flat, piece coordinates
 * @property {number[][][]} [folds]    unfold: fold lines [a, b] in piece coordinates
 * @property {boolean[]} [valleys]     unfold: per fold line, true when it folds toward you (dashed)
 * @property {{ text: string, at: number[] }[]} [notes]  unfold: edge numbers; edges with the same number are welded together
 *
 * @typedef {object} Blueprint
 * @property {Part[]} parts
 * @property {import("../design/index.js").Design} design  one or more labels per part; big parts are tiled with alignment marks
 * @property {{ step: number, text: string, parts: string[] }[]} assembly
 * @property {Mesh} mesh  the model scaled into the parts' frame, for a 3D view
 * @property {number[]} sizeMm  the finished object's width, depth and height
 */

const DEFAULTS = {
  method: "slotted", fill: "outline", sizeMm: 120, sizeBy: "largest", penMm: 1.2, label: "roll",
  slicesX: 2, slicesY: 2, layers: 8, fins: 6, rings: 2, faces: 0, ribSpacingMm: 8, join: "edge",
};
const METHODS = { slotted, stacked, radial, unfold, panels };
/** The margin asked for, kept small enough that a label still has room. */
const marginFor = (L, mm) => (Number.isFinite(Number(mm)) && mm !== null && mm !== "" ? Math.min(Math.max(0, Number(mm)), Math.min(L.width, L.height ?? L.maxHeight) / 4) : L.margin);
const count = (n, fallback, max = 40) => Math.min(max, Math.max(1, Math.round(Number(n) || fallback)));

/** @param {Mesh} mesh @param {BlueprintSettings} settings @returns {Blueprint} */
export function makeBlueprint(mesh, settings) {
  const s = { ...DEFAULTS, ...settings };
  if (settings.sizeMm === undefined && settings.heightMm !== undefined) Object.assign(s, { sizeMm: settings.heightMm, sizeBy: "height" });
  if (!(s.sizeMm > 0) || !(s.penMm > 0) || !(s.ribSpacingMm > 0)) throw new Error("blueprint: size, pen line and rib spacing must be above zero");
  const label = settings.label ?? (settings.printer === "hp6" ? "hp6" : settings.printer === "jd166" ? "a4" : "roll");
  if (!LABELS[label]) throw new Error(`blueprint: unknown label "${label}"; use ${Object.keys(LABELS).join(", ")}`);
  if (!METHODS[s.method]) throw new Error(`blueprint: unknown method "${s.method}"; use ${Object.keys(METHODS).join(", ")}`);
  Object.assign(s, {
    label, printer: LABELS[label].printer, sizeBy: s.sizeBy === "height" ? "height" : "largest",
    slicesX: count(s.slicesX, 2), slicesY: count(s.slicesY, 2), layers: count(s.layers, 8),
    marginMm: marginFor(LABELS[label], settings.marginMm),
    fins: Math.max(2, count(s.fins, 6, 24)), rings: count(s.rings, 2, 12), faces: s.faces ? Math.max(8, count(s.faces, 60, 400)) : 0,
  });
  delete s.heightMm;
  const scaled = fitSize(mesh, s.sizeMm, s.sizeBy);
  const solids = shells(scaled.positions);
  const lo = [0, 1, 2].map((a) => Math.min(...solids.map((x) => x.min[a]))), hi = [0, 1, 2].map((a) => Math.max(...solids.map((x) => x.max[a])));
  const { pieces, steps } = METHODS[s.method]({ solids, lo, hi, s });

  if (!pieces.length) throw new Error("blueprint: no piece is thicker than the pen line; try a bigger size or other settings");
  const { design, tiled, butted } = layout(pieces, s);
  const intro = [
    tiled.length && {
      text: `${list(tiled)} ${tiled.length > 1 ? "span" : "spans"} several labels: ${butted
        ? "lay them paper edge to paper edge so every match line runs straight across, then trace over the blank strip between them."
        : "cut on the dashed lines and line them up at the triangles, tip to tip."}`,
      parts: tiled,
    },
    { text: s.method === "unfold"
      ? "Trace each net: the outline and every thin line. Let it cool and peel it off."
      : "Trace each piece with the pen, let it cool and peel it off.", parts: pieces.map((p) => p.part.id) },
  ].filter(Boolean);
  const assembly = [...intro, ...steps].map((step, i) => ({ ...step, step: i + 1 }));
  return { parts: pieces.map((p) => p.part), design, assembly, mesh: scaled, sizeMm: hi.map((v, a) => v - lo[a]) };
}
