import { describe, expect, it } from "vitest";
import { DEFAULTS, decodeBlueprint, encodeBlueprint } from "../src/blueprint/urlState";

describe("blueprint settings in the address", () => {
  it("leaves defaults out entirely", () => {
    expect(encodeBlueprint(DEFAULTS)).toBe("");
    expect(decodeBlueprint(null)).toEqual(DEFAULTS);
  });

  it("writes only what changed, one short token each, and reads it back", () => {
    const state = { ...DEFAULTS, method: "unfold" as const, sizeMm: 150, penMm: 1.5, demo: "rocket", label: "48x48" as const };
    const text = encodeBlueprint(state);
    expect(text).toBe("mu_lq_dr_s150_p1.5");
    expect(decodeBlueprint(text)).toEqual(state);
  });

  it("ignores anything it does not understand", () => {
    expect(decodeBlueprint("zz_m?_s_x3")).toEqual({ ...DEFAULTS, slicesX: 3 });
  });
});
