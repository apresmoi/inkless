import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { beforeAll, describe, expect, it, vi } from "vitest";

let html = "";

beforeAll(async () => {
  // Render under a sub-path, the way GitHub Pages serves the site today.
  vi.stubEnv("BASE_URL", "/inkless/");
  const { default: Landing } = await import("../src/pages/index.astro");
  const container = await AstroContainer.create({ astroConfig: { site: "https://example.com", base: "/inkless" } });
  html = await container.renderToString(Landing, { partial: false });
});

describe("landing page", () => {
  it("pitches the product and leads to the designer and the terminal", () => {
    expect(html).toContain("Print stickers and labels on cheap Bluetooth thermal printers.");
    expect(html).toContain("No ink, no vendor app.");
    expect(html).toMatch(/href="\/inkless\/label\/"[^>]*>Open the label designer/);
    expect(html).toMatch(/href="#quick-start"[^>]*>Use it from your terminal or agent/);
  });

  it("has the how it works, tools, printers and quick start sections", () => {
    for (const id of ["how", "tools", "printers", "quick-start"]) expect(html).toContain(`id="${id}"`);
    for (const tool of ["Label designer", "Image studio", "3D modeler", "Blueprint for 3D pens"]) expect(html).toContain(tool);
    expect(html).toMatch(/href="\/inkless\/model\/"[^>]*>Model</);
    expect(html).toMatch(/href="\/inkless\/model\/"[^>]*>Open the 3D modeler/);
    for (const command of ["npx inkless preview", "npx inkless print", "npx inkless console", "npx inkless skill install"]) {
      expect(html).toContain(command);
    }
  });

  it("links each printer to its tagged Amazon page with the disclosure, and points new printers to the guide", () => {
    expect(html).toContain('src="/inkless/printers/pm290.jpg"');
    expect(html).toContain('src="/inkless/printers/hp6.jpg"');
    expect(html).toContain('src="/inkless/printers/jd166.jpg"');
    expect(html).toContain('href="https://www.amazon.com/dp/B0FLXNYD1G?tag=apresmoi-20"');
    expect(html).toContain('href="https://www.amazon.com/dp/B0FLXV24TF?tag=apresmoi-20"');
    expect(html).toContain('href="https://www.amazon.de/dp/B0F6L6CLPL?tag=apresmoi-20"');
    expect(html).toContain('href="https://www.amazon.de/dp/B0DJW6K87X?tag=apresmoi-20"');
    expect(html).toContain("54 mm paper refills");
    expect(html).toContain("12 mm tape refills");
    expect(html).toContain("A4 thermal paper");
    expect(html).toMatch(/rel="sponsored noopener nofollow"/);
    expect(html).toContain("As an Amazon Associate I earn from qualifying purchases.");
    expect(html).toContain("CONTRIBUTING.md#add-a-printer");
    expect(html).toContain("issues/new?template=add-printer.yml");
  });

  it("keeps every internal link and asset under the base path", () => {
    // Bundled page scripts are rewritten by the build, so only links and images count here.
    const internal = [...html.matchAll(/<(?:a|link|img)\b[^>]*\b(?:href|src)="(\/[^"]*)"/g)].map((match) => match[1]);
    expect(internal.length).toBeGreaterThan(10);
    expect(internal.filter((path) => !path.startsWith("/inkless/"))).toEqual([]);
  });
});
