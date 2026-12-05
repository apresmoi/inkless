// Renders the README banner from banner.html and real inkless label renders.
// Regenerate the labels first if formats change:
//   npx inkless preview --format parts-bin --out docs/hero/labels/parts-bin.png   (and the others)
// Then, with Playwright and cwebp available:
//   NODE_PATH="$(npm root -g)" node docs/hero/render.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = fileURLToPath(new URL(".", import.meta.url));
const png = join(tmpdir(), "inkless-banner.png");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 600 }, deviceScaleFactor: 2 });
await page.goto(`file://${join(here, "banner.html")}`, { waitUntil: "networkidle" });
await page.screenshot({ path: png });
await browser.close();
execFileSync("cwebp", ["-quiet", "-q", "88", png, "-o", join(here, "../assets/inkless-hero.webp")]);
console.log("docs/assets/inkless-hero.webp");
