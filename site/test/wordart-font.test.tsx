// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FontEntry, ParsedFont } from "@glyphcss/fonts";

const mocks = vi.hoisted(() => ({
  loadGoogleFont: vi.fn(),
  listGoogleFonts: vi.fn(),
}));

vi.mock("@glyphcss/fonts", async () => ({
  ...(await vi.importActual<typeof import("@glyphcss/fonts")>("@glyphcss/fonts")),
  loadGoogleFont: mocks.loadGoogleFont,
  listGoogleFonts: mocks.listGoogleFonts,
}));

import { useWordArtFont } from "../src/components/PrintApp/WordArtMode";

const INTER: FontEntry = {
  id: "inter",
  family: "Inter",
  weights: [400, 700],
  styles: ["normal"],
  subsets: ["latin"],
  defSubset: "latin",
  category: "sans-serif",
  type: "google",
};

function parsedFont(marker: number): ParsedFont {
  return {
    unitsPerEm: 1000 + marker,
    ascender: 800,
    descender: -200,
    lineGap: 0,
    glyph: () => ({ contours: [], advanceWidth: 500 }),
    kerning: () => 0,
  } as ParsedFont;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("useWordArtFont", () => {
  it("ignores a late font, clears a failed selection, and can retry that family", async () => {
    const roboto = deferred<ParsedFont>();
    const failedInter = deferred<ParsedFont>();
    const recoveredInter = deferred<ParsedFont>();
    mocks.listGoogleFonts.mockResolvedValue([INTER]);
    mocks.loadGoogleFont
      .mockImplementationOnce(() => roboto.promise)
      .mockImplementationOnce(() => failedInter.promise)
      .mockImplementationOnce(() => recoveredInter.promise);

    const { result } = renderHook(() => useWordArtFont());
    await waitFor(() => expect(result.current.catalog).toEqual([INTER]));
    expect(result.current.font).toBeNull();

    act(() => result.current.pickFamily("Inter"));
    await waitFor(() => expect(result.current.entry.family).toBe("Inter"));
    expect(result.current.font).toBeNull();

    await act(async () => { roboto.resolve(parsedFont(1)); await roboto.promise; });
    expect(result.current.entry.family).toBe("Inter");
    expect(result.current.font).toBeNull();

    await act(async () => {
      failedInter.reject(new Error("network down"));
      try { await failedInter.promise; } catch { /* expected */ }
    });
    await waitFor(() => expect(result.current.status).toContain("failed to load Inter: network down"));
    expect(result.current.font).toBeNull();

    act(() => result.current.pickFamily("Inter"));
    await waitFor(() => expect(mocks.loadGoogleFont).toHaveBeenCalledTimes(3));
    const recovered = parsedFont(2);
    await act(async () => { recoveredInter.resolve(recovered); await recoveredInter.promise; });
    await waitFor(() => expect(result.current.font).toBe(recovered));
    expect(result.current.status).toBe("");
  });
});
