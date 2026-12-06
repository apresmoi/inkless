// @ts-check
// The cutting methods that make flat cross sections: slotted (an egg crate
// of front-back and left-right pieces), stacked (level layers) and radial
// (fins around the centre, held by level rings). Each returns the pieces and
// the assembly steps that are its own.
import { axisFrame, family, finFrame, interlock, planes, cutSlots } from "./slice.js";

/** @typedef {import("./layout.js").Piece} Piece @typedef {import("./index.js").Part} Part */
/** @typedef {{ text: string, parts: string[] }} Step @typedef {{ pieces: Piece[], steps: Step[] }} MethodResult */
/** @typedef {{ solids: ReturnType<typeof import("./mesh.js").shells>, lo: number[], hi: number[], s: Required<import("./index.js").BlueprintSettings> }} Input */

/** "A1", "A1 and A2", "A1, A2 and A3" */
export const list = (ids) => (ids.length < 2 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`);
export const mm = (n) => `${Math.round(n)} mm`;
const unique = (ids) => [...new Set(ids)];

/** Pieces that cross nothing: say how to place them. @param {Part[]} parts @param {Step[]} steps */
function loose(parts, steps) {
  const ids = parts.filter((p) => !p.slots.length).map((p) => p.id);
  if (ids.length) steps.push({ text: `${list(ids)} ${ids.length > 1 ? "cross" : "crosses"} no other piece: hold ${ids.length > 1 ? "them" : "it"} in place using the 3D view and weld with the pen.`, parts: ids });
}

/** @param {Input & { inset?: number, minWidth?: number }} input  inset: shrink the pieces by this much, to sit inside panels @returns {MethodResult} */
export function slotted({ solids, lo, hi, s, inset = 0, minWidth = s.penMm }) {
  const xs = family(solids, planes(lo[0], hi[0], s.slicesX).map((x) => axisFrame("x", x)), "A", (i) => `front-back section ${i + 1}`, minWidth, undefined, inset);
  const ys = family(solids, planes(lo[1], hi[1], s.slicesY).map((y) => axisFrame("y", y)), "B", (i) => `left-right section ${i + 1}`, minWidth, undefined, inset);
  const joints = [];
  // An X piece and a Y piece meet on a vertical line: X is slotted from the top, Y from the bottom.
  for (const x of xs) for (const y of ys) {
    if (interlock(x, [y.frame.origin[1], 0], [0, 1], y, [x.frame.origin[0], 0], [0, 1], s.penMm)) joints.push({ x: x.id, y: y.id });
  }
  for (const part of [...xs, ...ys]) part.polygons = cutSlots(part);
  const steps = [];
  const standing = xs.filter((p) => p.slots.length).map((p) => p.id);
  const gap = s.slicesX > 1 ? `, ${mm((hi[0] - lo[0]) / (s.slicesX + 1))} apart` : "";
  if (standing.length) steps.push({ text: `Stand ${list(standing)} upright with the slots facing up${gap}.`, parts: standing });
  for (const y of ys) {
    const onto = unique(joints.filter((j) => j.y === y.id).map((j) => j.x));
    if (onto.length) steps.push({ text: `Slide ${y.id} down onto ${list(onto)} so the slots lock.`, parts: [y.id, ...onto] });
  }
  loose([...xs, ...ys], steps);
  steps.push({ text: "Weld each joint with a dot from the pen so the model stays rigid.", parts: [] });
  return {
    pieces: [...xs.map((part) => ({ part, hint: part.slots.length ? "slots at top" : "", cross: false })),
      ...ys.map((part) => ({ part, hint: part.slots.length ? "slots at base" : "", cross: false }))],
    steps,
  };
}

/** @param {Input} input @returns {MethodResult} */
export function stacked({ solids, lo, hi, s }) {
  const gap = (hi[2] - lo[2]) / s.layers;
  const cs = family(solids, Array.from({ length: s.layers }, (_, i) => axisFrame("z", lo[2] + (i + 0.5) * gap)), "C", (i) => `layer ${i + 1}`, s.penMm);
  const heights = unique(cs.map((p) => p.frame.origin[2]));
  const steps = heights.map((z, i) => {
    const ids = cs.filter((p) => p.frame.origin[2] === z).map((p) => p.id);
    return {
      text: i === 0 ? `Lay ${list(ids)} flat: the bottom layer.` : `Hold ${list(ids)} ${mm(gap)} above the layer below, centre crosses in line, and join them with short pen posts.`,
      parts: ids,
    };
  });
  return { pieces: cs.map((part) => ({ part, hint: `${part.name.split(",")[0]} at ${mm(part.frame.origin[2])}`, cross: true })), steps };
}

/** @param {Input} input @returns {MethodResult} */
export function radial({ solids, lo, hi, s }) {
  const angles = Array.from({ length: s.fins }, (_, i) => Math.round((i * 3600) / s.fins) / 10);
  // Fins stop a pen line short of the axis so they do not crowd each other there.
  const fins = family(solids, angles.map(finFrame), "F", (i) => `fin at ${angles[i]}°`, s.penMm, s.penMm);
  const rings = family(solids, planes(lo[2], hi[2], s.rings).map((z) => axisFrame("z", z)), "R", (i) => `ring ${i + 1}`, s.penMm);
  const joints = [];
  // A ring and a fin meet on a level line out from the axis: the ring is slotted from outside, the fin from inside.
  for (const ring of rings) for (const fin of fins) {
    const dir = fin.frame.u.slice(0, 2), z = ring.frame.origin[2];
    if (interlock(ring, [0, 0], dir, fin, [0, z], [1, 0], s.penMm)) joints.push({ ring: ring.id, fin: fin.id });
  }
  for (const part of [...rings, ...fins]) part.polygons = cutSlots(part);
  const steps = [];
  const held = rings.filter((r) => r.slots.length);
  if (held.length) {
    const where = held.map((r) => `${r.id} ${mm(r.frame.origin[2])} up`);
    steps.push({ text: `Hold ${list(where)}, level, centres on one vertical line, slots facing out.`, parts: held.map((r) => r.id) });
  }
  for (const fin of fins) {
    const into = unique(joints.filter((j) => j.fin === fin.id).map((j) => j.ring));
    if (into.length) steps.push({ text: `Slide ${fin.id} in toward the centre so its slots take ${list(into)}.`, parts: [fin.id, ...into] });
  }
  loose([...rings, ...fins], steps);
  steps.push({ text: "Weld each joint, and the fins to each other where they meet in the middle.", parts: [] });
  return {
    pieces: [...fins.map((part) => ({ part, hint: part.name.split(",")[0], cross: false })),
      ...rings.map((part) => ({ part, hint: `ring at ${mm(part.frame.origin[2])}`, cross: true }))],
    steps,
  };
}
