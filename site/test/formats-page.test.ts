import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { listFormats } from "inkless";
import { beforeAll, describe, expect, it, vi } from "vitest";

let html = "";

beforeAll(async () => {
  vi.stubEnv("BASE_URL", "/inkless/");
  const { default: Formats } = await import("../src/pages/formats.astro");
  const container = await AstroContainer.create({ astroConfig: { site: "https://example.com", base: "/inkless" } });
  // the gallery is a React island that only runs in the browser; the page around it is what is tested
  container.addServerRenderer({ name: "@astrojs/react", renderer: (await import("@astrojs/react/server.js")).default });
  container.addClientRenderer({ name: "@astrojs/react", entrypoint: "@astrojs/react/client.js" });
  html = await container.renderToString(Formats, { partial: false });
});

describe("formats page", () => {
  it("lists every built-in format with its id, and links each one into the designer", () => {
    expect(html).toContain("Start from a label that already works.");
    for (const f of listFormats()) {
      expect(html).toMatch(new RegExp(`<code[^>]*>${f.id}</code>`));
      expect(html).toContain(`href="/inkless/label/#format=${f.id}"`);
    }
  });

  it("shows the terminal commands for agents and links the docs", () => {
    expect(html).toContain("npx inkless preview --format parts-bin");
    expect(html).toContain("npx inkless console link --format wifi-qr");
    expect(html).toContain('href="/inkless/tools/formats/"');
  });
});
