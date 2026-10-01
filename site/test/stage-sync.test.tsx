// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useGlyphOutputSync } from "../src/components/PrintApp/stageShared";

function Observer({ host, onArt }: { host: HTMLElement; onArt: (art: string) => void }) {
  useGlyphOutputSync(host, onArt);
  return null;
}
afterEach(cleanup);

it("publishes cleared renderer output so a previous label cannot remain printable", async () => {
  const host = document.createElement("div");
  host.innerHTML = '<pre class="glyph-output">DUCK</pre>';
  const onArt = vi.fn();
  render(<Observer host={host} onArt={onArt} />);
  await waitFor(() => expect(onArt).toHaveBeenLastCalledWith("DUCK"));
  host.replaceChildren();
  await waitFor(() => expect(onArt).toHaveBeenLastCalledWith(""));
});
