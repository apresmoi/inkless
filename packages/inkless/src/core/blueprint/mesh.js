// @ts-check
// Mesh input and preparation: STL and OBJ parsing, scaling to the real height,
// and splitting into closed shells (a model may be several overlapping solids).

/** @typedef {import("./index.js").Mesh} Mesh */

/** @param {number[] | Float32Array} values @returns {Mesh} */
function toMesh(values, format) {
  if (!values.length || values.length % 9) throw new Error(`${format}: no complete triangles found`);
  const positions = Float32Array.from(values);
  if (positions.some((v) => !Number.isFinite(v))) throw new Error(`${format}: a vertex is not a number`);
  return { positions };
}

/**
 * Binary STL when the size matches the triangle count in the header, ASCII
 * otherwise (some binary files also start with "solid").
 * @param {Uint8Array | ArrayBuffer | string} input
 */
export function parseStl(input) {
  if (typeof input !== "string") {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = bytes.length >= 84 ? view.getUint32(80, true) : -1;
    if (84 + count * 50 === bytes.length) {
      const values = new Float32Array(count * 9);
      for (let t = 0; t < count; t++) for (let k = 0; k < 9; k++) values[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true);
      return toMesh(values, "stl");
    }
    input = new TextDecoder().decode(bytes);
  }
  const values = [];
  for (const m of input.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) values.push(Number(m[1]), Number(m[2]), Number(m[3]));
  return toMesh(values, "stl");
}

/**
 * OBJ `v` and `f` lines; polygons become triangle fans. OBJ files are Y up by
 * convention, so they are turned to Z up like STL: (x, y, z) -> (x, -z, y).
 * @param {string} text
 */
export function parseObj(text) {
  const vertices = [], values = [];
  for (const line of text.split(/\r?\n/)) {
    const [kind, ...fields] = line.trim().split(/\s+/);
    if (kind === "v") vertices.push([Number(fields[0]), -Number(fields[2]) || 0, Number(fields[1])]);
    if (kind !== "f") continue;
    const corners = fields.map((f) => {
      const i = parseInt(f, 10), v = vertices[i < 0 ? vertices.length + i : i - 1];
      if (!v) throw new Error(`obj: face refers to missing vertex ${f}`);
      return v;
    });
    for (let k = 1; k + 1 < corners.length; k++) values.push(...corners[0], ...corners[k], ...corners[k + 1]);
  }
  return toMesh(values, "obj");
}

/**
 * Scale uniformly so the model is `heightMm` tall along Z, centred on X and Y,
 * standing on z = 0. Every piece is measured in this frame.
 * @param {Mesh} mesh @param {number} heightMm @returns {Mesh}
 */
export function fitHeight(mesh, heightMm) {
  const p = mesh.positions, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) { min[i % 3] = Math.min(min[i % 3], p[i]); max[i % 3] = Math.max(max[i % 3], p[i]); }
  if (!(max[2] > min[2])) throw new Error("blueprint: the model is flat along Z (Z is up)");
  const scale = heightMm / (max[2] - min[2]);
  const origin = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
  return { positions: p.map((v, i) => (v - origin[i % 3]) * scale) };
}

/**
 * Split a triangle soup into shells: triangles joined through shared
 * vertices. Each shell is read on its own, then the shells are joined.
 * @param {Float32Array} p
 * @returns {{ positions: Float32Array, min: number[], max: number[] }[]}
 */
export function shells(p) {
  const count = p.length / 9, parent = Int32Array.from({ length: count }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const owner = new Map();
  for (let t = 0; t < count; t++) for (let v = 0; v < 3; v++) {
    const o = t * 9 + v * 3, key = `${p[o].toFixed(4)},${p[o + 1].toFixed(4)},${p[o + 2].toFixed(4)}`;
    const other = owner.get(key);
    if (other === undefined) owner.set(key, t); else parent[find(t)] = find(other);
  }
  const groups = new Map();
  for (let t = 0; t < count; t++) {
    const root = find(t), group = groups.get(root);
    if (group) group.push(t); else groups.set(root, [t]);
  }
  return [...groups.values()].map((tris) => {
    const positions = new Float32Array(tris.length * 9), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    tris.forEach((t, k) => {
      positions.set(p.subarray(t * 9, t * 9 + 9), k * 9);
      for (let i = 0; i < 9; i++) { min[i % 3] = Math.min(min[i % 3], p[t * 9 + i]); max[i % 3] = Math.max(max[i % 3], p[t * 9 + i]); }
    });
    return { positions, min, max };
  });
}
