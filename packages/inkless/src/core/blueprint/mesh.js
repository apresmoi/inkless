// @ts-check
// Mesh input and preparation: any model glyphcss reads (OBJ, STL, glTF/GLB,
// VOX) as a triangle soup, scaling to the real size, and splitting into closed
// shells (a model may be several overlapping solids).
import * as glyph from "@glyphcss/core";

/** @typedef {import("./index.js").Mesh} Mesh */

/** Model file types loadModel reads, by extension. */
export const MODEL_TYPES = /** @type {const} */ (["stl", "obj", "glb", "gltf", "vox"]);

// glyphcss scales every model to this size; makeBlueprint rescales it anyway.
const OPTIONS = { gridShift: 0 };

/** glyphcss polygons (Z up) -> triangle soup. @param {ReturnType<typeof glyph.parseObj>} result @param {string} format @returns {Mesh} */
function toMesh(result, format) {
  const values = [];
  for (const { vertices: v } of result.polygons) for (let k = 1; k + 1 < v.length; k++) values.push(...v[0], ...v[k], ...v[k + 1]);
  result.dispose();
  if (!values.length) throw new Error(`${format}: no complete triangles found`);
  const positions = Float32Array.from(values);
  if (positions.some((x) => !Number.isFinite(x))) throw new Error(`${format}: a vertex is not a number`);
  return { positions };
}

const bytesOf = (/** @type {Uint8Array | ArrayBuffer} */ input) => (input instanceof Uint8Array ? input : new Uint8Array(input));

/** Binary or ASCII STL, Z up. @param {Uint8Array | ArrayBuffer | string} input */
export const parseStl = (input) => toMesh(glyph.parseStl(typeof input === "string" ? input : bytesOf(input), OPTIONS), "stl");

/** OBJ text (Y up, turned to Z up); polygons become triangle fans, materials are ignored. @param {string} text */
export const parseObj = (text) => toMesh(glyph.parseObj(text, OPTIONS), "obj");

/**
 * Read a model file by its name's extension. glTF must have its buffers
 * inside the file (GLB, or base64 in the .gltf).
 * @param {string} name @param {Uint8Array | ArrayBuffer | string} data
 */
export function loadModel(name, data) {
  const type = name.toLowerCase().split(".").pop();
  const bytes = () => (typeof data === "string" ? new TextEncoder().encode(data) : bytesOf(data));
  if (type === "obj") return parseObj(typeof data === "string" ? data : new TextDecoder().decode(bytes()));
  if (type === "stl") return parseStl(data);
  if (type === "glb" || type === "gltf") {
    try {
      return toMesh(glyph.parseGltf(bytes(), OPTIONS), type);
    } catch (e) {
      if (/external buffer/.test(String(e))) throw new Error(`${name}: its data is in a separate file; save the model as .glb instead`);
      throw e;
    }
  }
  if (type === "vox") {
    const b = bytes();
    return toMesh(glyph.parseVox(/** @type {ArrayBuffer} */ (b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), OPTIONS), "vox");
  }
  throw new Error(`${name}: not a model file; use ${MODEL_TYPES.map((t) => `.${t}`).join(", ")}`);
}

/**
 * Scale uniformly so the model's largest side (or its height) is `sizeMm`,
 * centred on X and Y, standing on z = 0. Every piece is measured in this frame.
 * @param {Mesh} mesh @param {number} sizeMm @param {"largest" | "height"} by @returns {Mesh}
 */
export function fitSize(mesh, sizeMm, by) {
  const p = mesh.positions, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) { min[i % 3] = Math.min(min[i % 3], p[i]); max[i % 3] = Math.max(max[i % 3], p[i]); }
  if (!(max[2] > min[2])) throw new Error("blueprint: the model is flat along Z (Z is up)");
  const side = by === "height" ? max[2] - min[2] : Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const scale = sizeMm / side, origin = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2]];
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
