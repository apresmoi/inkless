// Renders the README header in both themes from hero.html and the gallery's
// glyph-art stickers. Needs Playwright and cwebp:
//   NODE_PATH="$(npm root -g)" node docs/hero/render.mjs
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = new URL("../../", import.meta.url).pathname;
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const html = readFileSync(join(root, "docs/hero/hero.html"), "utf8").replace(
  /\{\{([\w-]+)\}\}/g,
  (_, name) => escape(readFileSync(join(root, `site/src/data/stickers/${name}.txt`), "utf8").replace(/\n+$/, "")),
);

const work = mkdtempSync(join(tmpdir(), "inkless-hero-"));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 480 }, deviceScaleFactor: 2 });
for (const theme of ["dark", "light"]) {
  await page.setContent(html.replace("<html lang=\"en\">", `<html lang="en" data-theme="${theme}">`));
  const png = join(work, `${theme}.png`);
  await page.screenshot({ path: png });
  const name = theme === "dark" ? "inkless-hero.webp" : "inkless-hero-light.webp";
  execFileSync("cwebp", ["-quiet", "-q", "88", png, "-o", join(root, "docs/assets", name)]);
  console.log(`docs/assets/${name}`);
}
await browser.close();
