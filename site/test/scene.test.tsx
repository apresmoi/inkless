// @vitest-environment jsdom
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ParsedFont } from "@glyphcss/fonts";
import type { Polygon } from "@glyphcss/core";
import { compileScene, createGlyphOrthographicCamera } from "glyphcss";

vi.mock("@glyphcss/react", () => ({
  GlyphOrthographicCamera: ({ children }: { children: React.ReactNode }) => <div data-testid="camera">{children}</div>,
  GlyphScene: ({ children }: { children: React.ReactNode }) => <div data-testid="glyph-scene">{children}</div>,
  GlyphMesh: ({ id }: { id: string }) => <div data-testid="glyph-mesh" data-object-id={id} />,
}));

import {
  SceneFontImporter,
  SceneMeshImporter,
  createSceneModel,
  createScenePrimitive,
  createSceneWordArt,
  loadLocalSceneMesh,
  modelFormat,
  sceneObjectPolygons,
  scenePolygons,
  sceneReducer,
  type LocalMeshFile,
  type LocalMeshResource,
  type SceneState,
} from "../src/lib/scene";
import { SceneRail, SceneStage } from "../src/components/PrintApp/SceneMode";

const triangle: Polygon = {
  vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
  color: "#ffffff",
};

function file(name: string, text: string, bytes?: ArrayBuffer): LocalMeshFile {
  return {
    name,
    text: async () => text,
    arrayBuffer: async () => bytes ?? new TextEncoder().encode(text).buffer,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function resource(filename: string, dispose: () => void): LocalMeshResource {
  return { filename, format: "obj", polygons: [triangle], warnings: [], dispose };
}

function glb(json: object, binary: ArrayBuffer): ArrayBuffer {
  const sourceJson = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(sourceJson.byteLength / 4) * 4;
  const binaryBytes = new Uint8Array(binary);
  const binaryLength = Math.ceil(binaryBytes.byteLength / 4) * 4;
  const output = new ArrayBuffer(12 + 8 + jsonLength + 8 + binaryLength);
  const view = new DataView(output);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, output.byteLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  const jsonChunk = new Uint8Array(output, 20, jsonLength);
  jsonChunk.fill(0x20);
  jsonChunk.set(sourceJson);
  const binaryHeader = 20 + jsonLength;
  view.setUint32(binaryHeader, binaryLength, true);
  view.setUint32(binaryHeader + 4, 0x004e4942, true);
  new Uint8Array(output, binaryHeader + 8, binaryBytes.byteLength).set(binaryBytes);
  return output;
}

describe("scene state", () => {
  it("selects additions, applies transforms, and chooses a remaining object after removal", () => {
    let state: SceneState = { objects: [], selectedId: null };
    state = sceneReducer(state, { type: "add", object: createScenePrimitive("cube") });
    state = sceneReducer(state, { type: "add", object: createScenePrimitive("sphere", "sphere") });
    state = sceneReducer(state, { type: "transform", id: "sphere", patch: { position: [2, 3, 4] } });
    expect(state.selectedId).toBe("sphere");
    expect(state.objects[1].transform.position).toEqual([2, 3, 4]);

    state = sceneReducer(state, { type: "remove", id: "sphere" });
    expect(state.objects.map((object) => object.id)).toEqual(["cube"]);
    expect(state.selectedId).toBe("cube");
  });

  it("clears an old mesh at load start and rejects stale success and failure actions", () => {
    const oldModel = {
      ...createSceneModel("model", "old.obj"),
      polygons: [triangle],
      status: "ready" as const,
      loadToken: 4,
    };
    let state: SceneState = { objects: [oldModel], selectedId: "model" };
    state = sceneReducer(state, { type: "model-load-start", id: "model", token: 5, filename: "new.glb", format: "glb" });
    expect(state.objects[0]).toMatchObject({ status: "loading", polygons: [], loadToken: 5 });

    const afterStale = sceneReducer(state, { type: "model-load-success", id: "model", token: 4, polygons: [triangle] });
    expect(afterStale).toBe(state);
    expect(afterStale.objects[0]).toMatchObject({ status: "loading", polygons: [] });

    state = sceneReducer(state, { type: "model-load-failure", id: "model", token: 5, error: "bad model" });
    expect(state.objects[0]).toMatchObject({ status: "error", error: "bad model", polygons: [] });
  });

  it("clears an old word-art font while a replacement loads", () => {
    const parsed = fakeFont();
    const old = { ...createSceneWordArt("word"), parsedFont: parsed, fontStatus: "ready" as const };
    const state = sceneReducer({ objects: [old], selectedId: "word" }, {
      type: "font-load-start",
      id: "word",
      token: 3,
      font: old.wordArt.font,
    });
    expect(state.objects[0]).toMatchObject({ parsedFont: null, fontStatus: "loading", fontLoadToken: 3 });
    expect(sceneObjectPolygons(state.objects[0])).toEqual([]);
  });

  it("ignores a font that resolves after a newer family selection", async () => {
    let state: SceneState = { objects: [createSceneWordArt("word")], selectedId: "word" };
    const dispatch = (action: Parameters<typeof sceneReducer>[1]) => { state = sceneReducer(state, action); };
    const first = deferred<ParsedFont>();
    const second = deferred<ParsedFont>();
    const fonts = [first.promise, second.promise];
    const importer = new SceneFontImporter(dispatch, async () => fonts.shift()!);
    const oldSpec = (state.objects[0] as ReturnType<typeof createSceneWordArt>).wordArt.font;
    const nextSpec = { ...oldSpec, entry: { ...oldSpec.entry, id: "inter", family: "Inter" } };

    const p1 = importer.load("word", oldSpec);
    const p2 = importer.load("word", nextSpec);
    first.resolve(fakeFont());
    await p1;
    expect(state.objects[0]).toMatchObject({ fontStatus: "loading", parsedFont: null });

    const selectedFont = fakeFont();
    second.resolve(selectedFont);
    await p2;
    expect(state.objects[0]).toMatchObject({ fontStatus: "ready", parsedFont: selectedFont });
  });

  it("clears a ready font for an invalid family, blocks an older pending load, and permits recovery", async () => {
    const original = { ...createSceneWordArt("word"), parsedFont: fakeFont(), fontStatus: "ready" as const };
    let state: SceneState = { objects: [original], selectedId: "word" };
    const dispatch = (action: Parameters<typeof sceneReducer>[1]) => { state = sceneReducer(state, action); };
    const pending = deferred<ParsedFont>();
    const recovered = fakeFont();
    const loads = [pending.promise, Promise.resolve(recovered)];
    const importer = new SceneFontImporter(dispatch, async () => loads.shift()!);

    const oldLoad = importer.load("word", original.wordArt.font);
    importer.reject("word", original.wordArt.font, "Unknown font: Missing");
    expect(state.objects[0]).toMatchObject({ fontStatus: "error", fontError: "Unknown font: Missing", parsedFont: null });

    pending.resolve(fakeFont());
    await oldLoad;
    expect(state.objects[0]).toMatchObject({ fontStatus: "error", parsedFont: null });

    await importer.load("word", original.wordArt.font);
    expect(state.objects[0]).toMatchObject({ fontStatus: "ready", parsedFont: recovered });
  });
});

describe("local scene mesh import", () => {
  it("recognizes the four supported local model formats case-insensitively", () => {
    expect(["shape.OBJ", "shape.glb", "shape.gltf", "shape.stl"].map(modelFormat))
      .toEqual(["obj", "glb", "gltf", "stl"]);
    expect(modelFormat("shape.png")).toBeNull();
  });

  it("parses and recenters an OBJ through the public glyphcss parser", async () => {
    const result = await loadLocalSceneMesh([file("triangle.obj", [
      "v 0 0 0",
      "v 1 0 0",
      "v 0 1 0",
      "f 1 2 3",
    ].join("\n"))]);
    expect(result.format).toBe("obj");
    expect(result.polygons).toHaveLength(1);
    const vertices = result.polygons[0].vertices;
    expect(Math.min(...vertices.map((vertex) => vertex[1]))).toBe(-30);
    expect(Math.max(...vertices.map((vertex) => vertex[1]))).toBe(30);
    result.dispose();
  });

  it("resolves a local glTF companion buffer selected with the model", async () => {
    const buffer = new ArrayBuffer(42);
    const view = new DataView(buffer);
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => view.setFloat32(index * 4, value, true));
    [0, 1, 2].forEach((value, index) => view.setUint16(36 + index * 2, value, true));
    const gltf = JSON.stringify({
      asset: { version: "2.0" },
      buffers: [{ uri: "mesh.bin", byteLength: 42 }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 6 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    });
    const result = await loadLocalSceneMesh([
      file("triangle.gltf", gltf),
      file("mesh.bin", "", buffer),
    ]);
    expect(result.format).toBe("gltf");
    expect(result.polygons).toHaveLength(1);
    result.dispose();
  });

  it("parses local GLB and STL files through their public glyphcss parsers", async () => {
    const binary = new ArrayBuffer(42);
    const binaryView = new DataView(binary);
    [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => binaryView.setFloat32(index * 4, value, true));
    [0, 1, 2].forEach((value, index) => binaryView.setUint16(36 + index * 2, value, true));
    const doc = {
      asset: { version: "2.0" },
      buffers: [{ byteLength: 42 }],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: 36 },
        { buffer: 0, byteOffset: 36, byteLength: 6 },
      ],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 1, componentType: 5123, count: 3, type: "SCALAR" },
      ],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
      nodes: [{ mesh: 0 }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    };
    const glbResult = await loadLocalSceneMesh([file("triangle.glb", "", glb(doc, binary))]);
    expect(glbResult.polygons).toHaveLength(1);
    glbResult.dispose();

    const stlText = [
      "solid triangle",
      "facet normal 0 0 1",
      "outer loop",
      "vertex 0 0 0",
      "vertex 1 0 0",
      "vertex 0 1 0",
      "endloop",
      "endfacet",
      "endsolid triangle",
    ].join("\n");
    const stlResult = await loadLocalSceneMesh([file("triangle.stl", stlText)]);
    expect(stlResult.polygons).toHaveLength(1);
    stlResult.dispose();
  });

  it("disposes a late model result instead of publishing it over a newer load", async () => {
    let state: SceneState = { objects: [createSceneModel("model")], selectedId: "model" };
    const dispatch = (action: Parameters<typeof sceneReducer>[1]) => { state = sceneReducer(state, action); };
    const first = deferred<LocalMeshResource>();
    const second = deferred<LocalMeshResource>();
    const loads = [first.promise, second.promise];
    const loader = vi.fn(async () => loads.shift()!);
    const importer = new SceneMeshImporter(dispatch, loader);
    const disposeFirst = vi.fn();
    const disposeSecond = vi.fn();

    const p1 = importer.load("model", [file("first.obj", "")]);
    const p2 = importer.load("model", [file("second.obj", "")]);
    first.resolve(resource("first.obj", disposeFirst));
    await p1;
    expect(disposeFirst).toHaveBeenCalledOnce();
    expect(state.objects[0]).toMatchObject({ filename: "second.obj", status: "loading", polygons: [] });

    second.resolve(resource("second.obj", disposeSecond));
    await p2;
    expect(state.objects[0]).toMatchObject({ filename: "second.obj", status: "ready", polygons: [triangle] });
    importer.dispose();
    expect(disposeSecond).toHaveBeenCalledOnce();
  });
});

function fakeFont(): ParsedFont {
  return {
    unitsPerEm: 1000,
    ascender: 800,
    descender: -200,
    lineGap: 0,
    glyph: () => ({
      contours: [[[0, 0], [800, 0], [800, 800], [0, 800]]],
      advanceWidth: 900,
    }),
    kerning: () => 0,
  } as ParsedFont;
}

describe("scene composition", () => {
  it("wires the scene rail object actions, primitive selector, and local model chooser", () => {
    const onAddPrimitive = vi.fn();
    const onAddWordArt = vi.fn();
    const onAddModel = vi.fn();
    const onSelect = vi.fn();
    const onRemove = vi.fn();
    const onPrimitive = vi.fn();
    render(
      <SceneRail
        scene={{ objects: [createScenePrimitive("cube")], selectedId: "cube" }}
        catalog={[]}
        onAddPrimitive={onAddPrimitive}
        onAddWordArt={onAddWordArt}
        onAddModel={onAddModel}
        onSelect={onSelect}
        onRemove={onRemove}
        onPrimitive={onPrimitive}
        onWordArt={() => {}}
        onFontFamily={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "+ shape" }));
    fireEvent.click(screen.getByRole("button", { name: "+ text" }));
    fireEvent.click(screen.getByRole("button", { name: /Cube primitive/i }));
    fireEvent.change(screen.getByRole("combobox", { name: "Primitive" }), { target: { value: "sphere" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete Cube" }));
    const model = new File(["v 0 0 0"], "mesh.obj", { type: "text/plain" });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [model] } });

    expect(onAddPrimitive).toHaveBeenCalledOnce();
    expect(onAddWordArt).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith("cube");
    expect(onPrimitive).toHaveBeenCalledWith("cube", "sphere");
    expect(onRemove).toHaveBeenCalledWith("cube");
    expect(onAddModel).toHaveBeenCalledWith([model]);
  });

  it("uses the real WordArt composer for profile, extrusion, warp, and face colors", () => {
    const base = createSceneWordArt("word");
    const object = {
      ...base,
      parsedFont: fakeFont(),
      fontStatus: "ready" as const,
      wordArt: {
        ...base.wordArt,
        text: "A",
        profile: "round" as const,
        roundConvex: true,
        warpShape: "arch" as const,
        frontColor: "#112233",
        sideColor: "#445566",
        backColor: "#778899",
      },
    };
    const polygons = sceneObjectPolygons(object);
    expect(polygons.length).toBeGreaterThan(4);
    expect(new Set(polygons.map((polygon) => polygon.color))).toEqual(new Set(["#112233", "#445566", "#778899"]));
  });

  it("renders all ready objects under one shared camera and clears renderability when none are ready", () => {
    const onRenderableChange = vi.fn();
    const readyModel = { ...createSceneModel("model", "ready.obj"), status: "ready" as const, polygons: [triangle] };
    const scene: SceneState = {
      objects: [createScenePrimitive("cube"), readyModel, createSceneWordArt("loading-word")],
      selectedId: "cube",
    };
    const { rerender } = render(
      <SceneStage
        scene={scene}
        rotX={24}
        rotY={-32}
        zoom={60}
        renderMode="solid"
        glyphPalette="default"
        containerRef={() => {}}
        onRenderableChange={onRenderableChange}
      />,
    );
    expect(screen.getAllByTestId("camera")).toHaveLength(1);
    expect(screen.getAllByTestId("glyph-scene")).toHaveLength(1);
    expect(screen.getAllByTestId("glyph-mesh").map((element) => element.dataset.objectId)).toEqual(["cube", "model"]);
    expect(onRenderableChange).toHaveBeenLastCalledWith(true);

    rerender(
      <SceneStage
        scene={{ objects: [createSceneModel("model", "loading.glb")], selectedId: "model" }}
        rotX={24}
        rotY={-32}
        zoom={60}
        renderMode="solid"
        glyphPalette="default"
        containerRef={() => {}}
        onRenderableChange={onRenderableChange}
      />,
    );
    expect(screen.queryAllByTestId("glyph-mesh")).toHaveLength(0);
    expect(onRenderableChange).toHaveBeenLastCalledWith(false);
  });

  it("renders a composed primitive and WordArt mesh through glyphcss and responds to object transforms", () => {
    const primitive = {
      ...createScenePrimitive("cube"),
      size: 24,
      transform: {
        position: [0, -24, 0] as [number, number, number],
        rotation: [18, 24, 0] as [number, number, number],
        scale: [1, 1, 1] as [number, number, number],
      },
    };
    const baseWord = createSceneWordArt("word");
    const word = {
      ...baseWord,
      parsedFont: fakeFont(),
      fontStatus: "ready" as const,
      wordArt: { ...baseWord.wordArt, text: "A", size: 24, depth: 6 },
      transform: {
        position: [0, 18, 0] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
        scale: [1, 1, 1] as [number, number, number],
      },
    };
    const state: SceneState = { objects: [primitive, word], selectedId: "word" };
    const camera = createGlyphOrthographicCamera({ rotX: 68, rotY: -24, zoom: 0.75 });
    const first = compileScene({
      polygons: scenePolygons(state),
      camera,
      cols: 80,
      rows: 40,
      mode: "solid",
      useColors: false,
      colorEncoding: "spans",
    }).inner;
    expect(first.trim()).not.toBe("");

    const moved = sceneReducer(state, { type: "transform", id: "word", patch: { position: [0, 30, 0] } });
    const second = compileScene({
      polygons: scenePolygons(moved),
      camera,
      cols: 80,
      rows: 40,
      mode: "solid",
      useColors: false,
      colorEncoding: "spans",
    }).inner;
    expect(second.trim()).not.toBe("");
    expect(second).not.toBe(first);
  });
});
