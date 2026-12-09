import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { disposeGroup } from "../src/scene/shapeGeometry";

describe("3D scene cleanup", () => {
  it("frees old materials only after the replacements draw, so shaders are not recompiled on every edit", () => {
    vi.useFakeTimers();
    const group = new THREE.Group();
    const material = new THREE.MeshStandardMaterial();
    const geometry = new THREE.BoxGeometry();
    group.add(new THREE.Mesh(geometry, material));
    const freedMaterial = vi.spyOn(material, "dispose"), freedGeometry = vi.spyOn(geometry, "dispose");
    disposeGroup(group);
    expect(group.children).toHaveLength(0);
    expect(freedGeometry).toHaveBeenCalled();
    expect(freedMaterial).not.toHaveBeenCalled(); // still holding its compiled shader while the new frame draws
    vi.runAllTimers();
    expect(freedMaterial).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
