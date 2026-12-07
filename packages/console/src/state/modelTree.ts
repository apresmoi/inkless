// Pure scene-graph types and immutable operations for the 3D Model Studio.
// Strictly compatible with inkless's BuildDoc / Shape (including recursive groups).
import * as THREE from "three";
import type { Profile, Vec2, Vec3 } from "inkless";

export type ShapeOp = "add" | "cut" | "keep";
export type MirrorAxis = "x" | "y" | "z";
export type ShapeToolKind = "box" | "cylinder" | "cone" | "sphere" | "extrude" | "revolve";

export type ShapeCommon = {
  id?: string;
  op?: ShapeOp;
  at?: Vec3;
  turn?: Vec3;
  mirror?: MirrorAxis[];
  name?: string;
  hidden?: boolean;
};

export type LeafShapeBody =
  | { kind: "box"; size: Vec3 }
  | { kind: "cylinder"; d: number; h: number; top?: number; sides?: number }
  | { kind: "sphere"; d: number }
  | { kind: "extrude"; profile: Profile; h: number; from?: "base" | "center"; twist?: number; scale?: number }
  | { kind: "revolve"; profile: Profile; r?: number; angle?: number };

export type GroupShapeBody = { kind: "group"; shapes: ModelShape[] };
export type ModelShapeBody = LeafShapeBody | GroupShapeBody;
export type LeafShape = LeafShapeBody & ShapeCommon;
export type GroupShape = GroupShapeBody & ShapeCommon;
export type ModelShape = ModelShapeBody & ShapeCommon;
export type ModelBuildDoc = { shapes: ModelShape[] };

export type ShapeLocation = {
  shape: ModelShape;
  parentId: string | null;
  index: number;
  siblings: ModelShape[];
  ancestors: GroupShape[];
  depth: number;
};

const ZERO: Vec3 = [0, 0, 0];

export const SHAPE_TOOL_KINDS: readonly ShapeToolKind[] = ["box", "cylinder", "cone", "sphere", "extrude", "revolve"];

export const KIND_NAMES: Record<ShapeToolKind, string> = {
  box: "Box",
  cylinder: "Cylinder",
  cone: "Cone",
  sphere: "Sphere",
  extrude: "Extrude",
  revolve: "Revolve",
};

const NEW_SHAPES: Record<ShapeToolKind, LeafShape> = {
  box: { kind: "box", size: [30, 30, 30] },
  cylinder: { kind: "cylinder", d: 20, h: 30 },
  cone: { kind: "cylinder", d: 30, h: 30, top: 0 },
  sphere: { kind: "sphere", d: 30 },
  extrude: { kind: "extrude", profile: { shape: "star", points: 5, d: 40, inner: 0.5 }, h: 10 },
  revolve: { kind: "revolve", profile: { shape: "circle", d: 8 }, r: 16 },
};

/** Grouped starter example: a "Body" folder with a box and a through-hole cylinder cut. */
export const STARTER_BUILD: ModelBuildDoc = {
  shapes: [
    {
      id: "g-body",
      kind: "group",
      name: "Body",
      shapes: [
        { id: "s-box", kind: "box", size: [60, 40, 30] },
        { id: "s-hole", kind: "cylinder", d: 16, h: 40, op: "cut", at: [0, 0, -5] },
      ],
    },
  ],
};

let idSeq = 1;
export function newShapeId(prefix = "s"): string {
  return `${prefix}-${idSeq++}-${Math.random().toString(36).slice(2, 6)}`;
}

export function isGroup(s: ModelShape): s is GroupShape {
  return s.kind === "group";
}

function cloneProfile(profile: Profile): Profile {
  if (profile.shape === "rect") return { ...profile, size: [...profile.size] as Vec2 };
  if (profile.shape === "points") return { ...profile, points: profile.points.map((p) => [...p] as Vec2) };
  return { ...profile };
}

export function createShape(kind: ShapeToolKind, offset: Vec3 = [0, 0, 0]): LeafShape {
  const base = NEW_SHAPES[kind];
  const copy = base.kind === "box"
    ? { ...base, size: [...base.size] as Vec3 }
    : base.kind === "extrude" || base.kind === "revolve"
      ? { ...base, profile: cloneProfile(base.profile) }
      : { ...base };
  return { ...copy, id: newShapeId("s"), at: [...offset] as Vec3 };
}

export function createGroup(shapes: ModelShape[] = [], name = "Group"): GroupShape {
  return { id: newShapeId("g"), kind: "group", name, shapes };
}

/** Deep-clone a leaf shape or group with fresh unique IDs, optionally shifting X. */
export function cloneShape(s: ModelShape, shiftX = 0): ModelShape {
  const at: Vec3 = [...(s.at ?? ZERO)] as Vec3;
  if (shiftX) at[0] = Math.min(200, at[0] + shiftX);
  const turn = s.turn ? ([...s.turn] as Vec3) : undefined;
  const mirror = s.mirror ? [...s.mirror] : undefined;
  const common: ShapeCommon = {
    id: newShapeId(s.kind === "group" ? "g" : "s"),
    ...(s.op ? { op: s.op } : {}),
    ...(s.at || shiftX ? { at } : {}),
    ...(turn ? { turn } : {}),
    ...(mirror ? { mirror } : {}),
    ...(s.name ? { name: s.name } : {}),
    ...(s.hidden ? { hidden: true } : {}),
  };
  if (s.kind === "group") {
    return { ...common, kind: "group", shapes: s.shapes.map((child) => cloneShape(child, 0)) };
  }
  if (s.kind === "box") return { ...s, ...common, size: [...s.size] as Vec3 };
  if (s.kind === "extrude" || s.kind === "revolve") return { ...s, ...common, profile: cloneProfile(s.profile) };
  return { ...s, ...common };
}

/** Ensure every shape and group in the document has a unique id. */
export function ensureIds(doc: ModelBuildDoc): ModelBuildDoc {
  const seen = new Set<string>();
  const walk = (list: ModelShape[]): ModelShape[] => list.map((s) => {
    const id = s.id && !seen.has(s.id) ? s.id : newShapeId(s.kind === "group" ? "g" : "s");
    seen.add(id);
    if (s.kind === "group") return { ...s, id, shapes: walk(s.shapes ?? []) };
    return { ...s, id };
  });
  return { shapes: walk(Array.isArray(doc?.shapes) ? doc.shapes : []) };
}

const r = (n: number) => Math.round(n);
const leafToolKind = (s: LeafShape): ShapeToolKind => (s.kind === "cylinder" && s.top === 0 ? "cone" : s.kind);

/** Short human-readable label for a layer row. */
export function describeShape(s: ModelShape): string {
  if (s.kind === "group") return s.name || "Group";
  const name = s.name || KIND_NAMES[leafToolKind(s)];
  if (s.kind === "box") return `${name} ${s.size.map(r).join(" x ")}`;
  if (s.kind === "cylinder") return `${name} ⌀${r(s.d)} x ${r(s.h)}`;
  if (s.kind === "sphere") return `${name} ⌀${r(s.d)}`;
  if (s.kind === "extrude") return `${name} ${s.profile.shape} x ${r(s.h)}`;
  return `${name} ${s.profile.shape}`;
}

export function findById(doc: ModelBuildDoc, id: string): ShapeLocation | null {
  const walk = (list: ModelShape[], parentId: string | null, ancestors: GroupShape[], depth: number): ShapeLocation | null => {
    for (let index = 0; index < list.length; index++) {
      const shape = list[index];
      if (shape.id === id) return { shape, parentId, index, siblings: list, ancestors, depth };
      if (shape.kind === "group") {
        const hit = walk(shape.shapes, shape.id ?? null, [...ancestors, shape], depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(doc.shapes, null, [], 0);
}

export function flattenAllIds(doc: ModelBuildDoc): string[] {
  const out: string[] = [];
  const walk = (list: ModelShape[]) => {
    for (const s of list) {
      if (s.id) out.push(s.id);
      if (s.kind === "group") walk(s.shapes);
    }
  };
  walk(doc.shapes);
  return out;
}

export function flattenVisibleIds(doc: ModelBuildDoc, collapsed: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (list: ModelShape[]) => {
    for (const s of list) {
      if (s.id) out.push(s.id);
      if (s.kind === "group" && (!s.id || !collapsed.has(s.id))) walk(s.shapes);
    }
  };
  walk(doc.shapes);
  return out;
}

export function findLastLeafId(doc: ModelBuildDoc): string | null {
  let last: string | null = null;
  const walk = (list: ModelShape[]) => {
    for (const s of list) {
      if (s.kind === "group") walk(s.shapes);
      else if (s.id) last = s.id;
    }
  };
  walk(doc.shapes);
  return last ?? doc.shapes[0]?.id ?? null;
}

export function countAllShapes(doc: ModelBuildDoc): number {
  let count = 0;
  const walk = (list: ModelShape[]) => {
    for (const s of list) {
      if (s.kind === "group") walk(s.shapes);
      else count++;
    }
  };
  walk(doc.shapes);
  return count;
}

export function countVisibleShapes(doc: ModelBuildDoc): number {
  let count = 0;
  const walk = (list: ModelShape[]) => {
    for (const s of list) {
      if (s.hidden) continue;
      if (s.kind === "group") walk(s.shapes);
      else count++;
    }
  };
  walk(doc.shapes);
  return count;
}

export function isEffectivelyHidden(doc: ModelBuildDoc, id: string): boolean {
  const loc = findById(doc, id);
  if (!loc) return false;
  return Boolean(loc.shape.hidden || loc.ancestors.some((a) => a.hidden));
}

function mapTree(list: ModelShape[], fn: (s: ModelShape) => ModelShape): ModelShape[] {
  let changed = false;
  const next = list.map((s) => {
    let cur = s;
    if (cur.kind === "group") {
      const nextChildren = mapTree(cur.shapes, fn);
      if (nextChildren !== cur.shapes) cur = { ...cur, shapes: nextChildren };
    }
    const mapped = fn(cur);
    if (mapped !== s) changed = true;
    return mapped;
  });
  return changed ? next : list;
}

export function updateShape(doc: ModelBuildDoc, id: string, updater: (s: ModelShape) => ModelShape): ModelBuildDoc {
  const shapes = mapTree(doc.shapes, (s) => (s.id === id ? updater(s) : s));
  return shapes === doc.shapes ? doc : { shapes };
}

export function patchShape(doc: ModelBuildDoc, id: string, patch: Partial<ModelShape>): ModelBuildDoc {
  return updateShape(doc, id, (s) => ({ ...s, ...patch } as ModelShape));
}

export function toggleHidden(doc: ModelBuildDoc, id: string): ModelBuildDoc {
  return updateShape(doc, id, (s) => {
    if (s.hidden) {
      const next = { ...s };
      delete next.hidden;
      return next;
    }
    return { ...s, hidden: true };
  });
}

function replaceChildren(doc: ModelBuildDoc, parentId: string | null, updater: (list: ModelShape[]) => ModelShape[]): ModelBuildDoc {
  if (parentId === null) {
    const shapes = updater(doc.shapes);
    return shapes === doc.shapes ? doc : { shapes };
  }
  return updateShape(doc, parentId, (s) => (s.kind === "group" ? { ...s, shapes: updater(s.shapes) } : s));
}

/**
 * Add a shape into the scene. If `activeId` points to a group, appends inside
 * that group; if it points to a leaf inside a group, inserts right after it in
 * that group; otherwise appends at the root level.
 */
export function addShape(doc: ModelBuildDoc, shape: ModelShape, activeId?: string | null): ModelBuildDoc {
  const withId = shape.id ? shape : { ...shape, id: newShapeId(shape.kind === "group" ? "g" : "s") };
  if (activeId) {
    const loc = findById(doc, activeId);
    if (loc) {
      if (loc.shape.kind === "group" && withId.kind !== "group") {
        return replaceChildren(doc, loc.shape.id!, (list) => [...list, withId]);
      }
      return replaceChildren(doc, loc.parentId, (list) => {
        const next = [...list];
        next.splice(loc.index + 1, 0, withId);
        return next;
      });
    }
  }
  return { shapes: [...doc.shapes, withId] };
}

export function removeShapes(doc: ModelBuildDoc, ids: string[]): ModelBuildDoc {
  const drop = new Set(ids);
  const filterList = (list: ModelShape[]): ModelShape[] => {
    const out: ModelShape[] = [];
    for (const s of list) {
      if (s.id && drop.has(s.id)) continue;
      if (s.kind === "group") out.push({ ...s, shapes: filterList(s.shapes) });
      else out.push(s);
    }
    return out;
  };
  return { shapes: filterList(doc.shapes) };
}

export function duplicateShape(doc: ModelBuildDoc, id: string, shiftX = 12): { doc: ModelBuildDoc; newId: string | null } {
  const loc = findById(doc, id);
  if (!loc) return { doc, newId: null };
  const copy = cloneShape(loc.shape, shiftX);
  const nextDoc = replaceChildren(doc, loc.parentId, (list) => {
    const next = [...list];
    next.splice(loc.index + 1, 0, copy);
    return next;
  });
  return { doc: nextDoc, newId: copy.id ?? null };
}

export function moveShapeOrder(doc: ModelBuildDoc, id: string, delta: -1 | 1): ModelBuildDoc {
  const loc = findById(doc, id);
  if (!loc) return doc;
  const to = loc.index + delta;
  if (to < 0 || to >= loc.siblings.length) return doc;
  return replaceChildren(doc, loc.parentId, (list) => {
    const next = [...list];
    [next[loc.index], next[to]] = [next[to], next[loc.index]];
    return next;
  });
}

function hasAncestorIn(loc: ShapeLocation, set: ReadonlySet<string>): boolean {
  return loc.ancestors.some((a) => !!a.id && set.has(a.id));
}

/**
 * Wrap the given node IDs in a new group placed at the first selected item's
 * location. Descendants of another selected group are automatically kept inside
 * their parent rather than duplicated.
 */
export function groupShapes(doc: ModelBuildDoc, ids: string[], name = "Group"): { doc: ModelBuildDoc; groupId: string | null } {
  const idSet = new Set(ids);
  const allOrder = flattenAllIds(doc);
  const topIds = allOrder.filter((id) => {
    if (!idSet.has(id)) return false;
    const loc = findById(doc, id);
    return !!loc && !hasAncestorIn(loc, idSet);
  });
  if (!topIds.length) return { doc, groupId: null };

  const firstLoc = findById(doc, topIds[0])!;
  const picked: ModelShape[] = topIds.map((id) => findById(doc, id)!.shape);
  const group = createGroup(picked, name);
  const drop = new Set(topIds);

  const rebuild = (list: ModelShape[]): ModelShape[] => {
    const out: ModelShape[] = [];
    for (const s of list) {
      if (s.id === firstLoc.shape.id) {
        out.push(group);
        continue;
      }
      if (s.id && drop.has(s.id)) continue;
      if (s.kind === "group") out.push({ ...s, shapes: rebuild(s.shapes) });
      else out.push(s);
    }
    return out;
  };
  return { doc: { shapes: rebuild(doc.shapes) }, groupId: group.id! };
}

/** Local rigid matrix for one shape or group: T(at) * Rz * Ry * Rx. */
export function shapeLocalMatrix(s: Pick<ModelShape, "at" | "turn">): THREE.Matrix4 {
  const at = s.at ?? ZERO;
  const turn = s.turn ?? ZERO;
  const euler = new THREE.Euler(
    THREE.MathUtils.degToRad(turn[0]),
    THREE.MathUtils.degToRad(turn[1]),
    THREE.MathUtils.degToRad(turn[2]),
    "ZYX",
  );
  const quat = new THREE.Quaternion().setFromEuler(euler);
  return new THREE.Matrix4().compose(new THREE.Vector3(at[0], at[1], at[2]), quat, new THREE.Vector3(1, 1, 1));
}

/** Combined transform matrix of all ancestor groups of `id` (root -> ... -> parent). */
export function computeAncestorMatrix(doc: ModelBuildDoc, id: string): THREE.Matrix4 {
  const mat = new THREE.Matrix4();
  const loc = findById(doc, id);
  if (!loc || !loc.ancestors.length) return mat;
  for (const ancestor of loc.ancestors) {
    mat.multiply(shapeLocalMatrix(ancestor));
  }
  return mat;
}

const isZeroVec = (v?: Vec3) => !v || (v[0] === 0 && v[1] === 0 && v[2] === 0);
const round1 = (n: number) => Math.round(n * 10) / 10 || 0;
const normDeg = (rad: number) => {
  let d = Math.round(THREE.MathUtils.radToDeg(rad));
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d || 0;
};

/** Lift a group's children into its parent list, baking the group's transform into each child. */
export function ungroupShape(doc: ModelBuildDoc, groupId: string): { doc: ModelBuildDoc; childIds: string[] } {
  const loc = findById(doc, groupId);
  if (!loc || loc.shape.kind !== "group") return { doc, childIds: [] };
  const group = loc.shape;
  const hasTransform = !isZeroVec(group.at) || !isZeroVec(group.turn);
  const groupMat = hasTransform ? shapeLocalMatrix(group) : null;

  const lifted = group.shapes.map((child): ModelShape => {
    if (!groupMat) return child;
    const composed = groupMat.clone().multiply(shapeLocalMatrix(child));
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    composed.decompose(pos, quat, scale);
    const euler = new THREE.Euler().setFromQuaternion(quat, "ZYX");
    const at: Vec3 = [round1(pos.x), round1(pos.y), round1(pos.z)];
    const turn: Vec3 = [normDeg(euler.x), normDeg(euler.y), normDeg(euler.z)];
    return {
      ...child,
      at,
      ...(isZeroVec(turn) ? {} : { turn }),
    };
  });

  const nextDoc = replaceChildren(doc, loc.parentId, (list) => {
    const next = [...list];
    next.splice(loc.index, 1, ...lifted);
    return next;
  });
  return { doc: nextDoc, childIds: lifted.map((c) => c.id!).filter(Boolean) };
}

/** Check whether `candidateDescendantId` is `ancestorId` itself or nested inside it. */
function isSameOrDescendant(doc: ModelBuildDoc, ancestorId: string, candidateDescendantId: string): boolean {
  if (ancestorId === candidateDescendantId) return true;
  const loc = findById(doc, candidateDescendantId);
  return !!loc && loc.ancestors.some((a) => a.id === ancestorId);
}

/** Move a shape or group into a target group (appended at the end). */
export function moveIntoGroup(doc: ModelBuildDoc, id: string, targetGroupId: string): ModelBuildDoc {
  if (isSameOrDescendant(doc, id, targetGroupId)) return doc;
  const loc = findById(doc, id);
  const target = findById(doc, targetGroupId);
  if (!loc || !target || target.shape.kind !== "group") return doc;
  if (loc.parentId === targetGroupId) return doc;
  const removed = removeShapes(doc, [id]);
  return replaceChildren(removed, targetGroupId, (list) => [...list, loc.shape]);
}

/** Move a shape or group out of its parent group, placed right after the parent group. */
export function moveOutOfGroup(doc: ModelBuildDoc, id: string): ModelBuildDoc {
  const loc = findById(doc, id);
  if (!loc || !loc.parentId) return doc;
  const parentLoc = findById(doc, loc.parentId);
  if (!parentLoc) return doc;
  const removed = removeShapes(doc, [id]);
  return replaceChildren(removed, parentLoc.parentId, (list) => {
    const parentIdx = list.findIndex((s) => s.id === loc.parentId);
    const next = [...list];
    next.splice(parentIdx >= 0 ? parentIdx + 1 : next.length, 0, loc.shape);
    return next;
  });
}

/** Find a sibling group (preferring the one immediately above, else below) to move `id` into. */
export function findNearestSiblingGroup(doc: ModelBuildDoc, id: string): GroupShape | null {
  const loc = findById(doc, id);
  if (!loc) return null;
  for (let i = loc.index - 1; i >= 0; i--) {
    const s = loc.siblings[i];
    if (s.kind === "group" && s.id !== id) return s;
  }
  for (let i = loc.index + 1; i < loc.siblings.length; i++) {
    const s = loc.siblings[i];
    if (s.kind === "group" && s.id !== id) return s;
  }
  return null;
}

function sameOwnProps(a: ModelShape, b: ModelShape): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind === "group" && b.kind === "group") {
    return a.name === b.name
      && a.op === b.op
      && a.hidden === b.hidden
      && a.at === b.at
      && a.turn === b.turn
      && a.mirror === b.mirror;
  }
  return false;
}

/** Find the first ID whose own properties changed between two snapshots (for undo/redo focus). */
export function findChangedId(before: ModelBuildDoc, after: ModelBuildDoc, fallback: string | null): string | null {
  if (fallback) {
    const a = findById(after, fallback)?.shape;
    const b = findById(before, fallback)?.shape;
    if (a && (!b || !sameOwnProps(b, a))) return fallback;
  }
  const afterIds = flattenAllIds(after);
  for (const id of afterIds) {
    const a = findById(after, id)?.shape;
    const b = findById(before, id)?.shape;
    if (a && (!b || !sameOwnProps(b, a))) return id;
  }
  if (fallback && findById(after, fallback)) return fallback;
  return findLastLeafId(after);
}
