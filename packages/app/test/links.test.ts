import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { shareLink, type Design } from "inkless";
import { parseAppUrl, resolveAppLink } from "../src/links";

describe("App Link routing", () => {
  it("parses inkless.sh tool URLs and ignores unrelated hosts", () => {
    expect(parseAppUrl("https://inkless.sh/label/#d=abc123")).toEqual({
      tool: "label",
      hash: "#d=abc123",
      share: { design: "abc123" },
    });
    expect(parseAppUrl("https://inkless.sh/label#format=parts-bin&printer=hp6")).toEqual({
      tool: "label",
      hash: "#format=parts-bin&printer=hp6",
      share: { format: "parts-bin", printer: "hp6" },
    });
    expect(parseAppUrl("https://inkless.sh/image/")).toEqual({
      tool: "image",
      hash: "",
      share: {},
    });
    expect(parseAppUrl("https://inkless.sh/blueprint/")).toEqual({
      tool: "blueprint",
      hash: "",
      share: {},
    });
    expect(parseAppUrl("https://inkless.sh/label/?format=parts-bin")).toEqual({
      tool: "label",
      hash: "",
      share: { format: "parts-bin" },
    });
    expect(parseAppUrl("https://example.com/label/#d=abc123")).toBeNull();
    expect(parseAppUrl("not-a-url")).toBeNull();
  });

  it("round-trips a core shareLink(design) into a normalized Design for PM290 and HP6-C", async () => {
    const pmDesign: Design = {
      version: 1,
      title: "USB-C cables",
      printer: "pm290",
      size: { widthMm: 48, heightMm: 30 },
      pages: [
        {
          id: "p1",
          elements: [
            { id: "t1", type: "text", x: 3, y: 5, w: 42, h: 12, text: "USB-C", weight: 700, align: "center" },
          ],
        },
      ],
    };
    const url = await shareLink(pmDesign);
    const resolved = await resolveAppLink(url);
    expect(resolved?.tool).toBe("label");
    expect(resolved?.design?.title).toBe("USB-C cables");
    expect(resolved?.design?.printer).toBe("pm290");
    expect(resolved?.design?.pages[0].elements[0]).toMatchObject({ type: "text", text: "USB-C" });

    const hp6Design: Design = {
      version: 1,
      title: "Power",
      printer: "hp6",
      size: { widthMm: 36, heightMm: 12 },
      pages: [
        {
          id: "p1",
          elements: [
            { id: "t1", type: "text", x: 2, y: 2, w: 32, h: 8, text: "24V PSU", align: "center" },
          ],
        },
      ],
    };
    const hp6Resolved = await resolveAppLink(await shareLink(hp6Design));
    expect(hp6Resolved?.design?.printer).toBe("hp6");
    expect(hp6Resolved?.design?.size).toEqual({ widthMm: 36, heightMm: 12 });
  });

  it("resolves built-in format links and rejects damaged links", async () => {
    const resolved = await resolveAppLink("https://inkless.sh/label/#format=parts-bin&printer=pm290");
    expect(resolved?.tool).toBe("label");
    expect(resolved?.design?.printer).toBe("pm290");
    expect(resolved?.design?.format?.id).toBe("parts-bin");

    await expect(resolveAppLink("https://inkless.sh/label/#d=not-valid-base64!!!")).rejects.toThrow();
    await expect(resolveAppLink("https://inkless.sh/label/#format=does-not-exist")).rejects.toThrow(/no format/i);
  });

  it("publishes a valid Android App Links assetlinks.json under site/public/.well-known", () => {
    const assetLinksPath = resolve(import.meta.dirname, "../../../site/public/.well-known/assetlinks.json");
    const parsed = JSON.parse(readFileSync(assetLinksPath, "utf8"));
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0]).toMatchObject({
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "sh.inkless.app",
      },
    });
    expect(parsed[0].target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });
});
