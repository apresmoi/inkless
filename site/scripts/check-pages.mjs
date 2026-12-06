import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { origin, base as siteBase } from "../site.config.mjs";

const base = `${siteBase.replace(/\/$/, "")}/`;
const root = resolve(fileURLToPath(new URL("../dist", import.meta.url)));
const failures = [];

async function filesBelow(directory) {
  const output = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...(await filesBelow(path)));
    else output.push(path);
  }
  return output;
}

function pageURL(path) {
  const name = relative(root, path).split(sep).join("/");
  if (name === "index.html") return base;
  if (name.endsWith("/index.html")) return `${base}${name.slice(0, -"index.html".length)}`;
  return `${base}${name}`;
}

function artifactPath(pathname) {
  if (!pathname.startsWith(base)) return null;
  const relativePath = decodeURIComponent(pathname.slice(base.length));
  const candidate = resolve(root, relativePath);
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) return null;
  if (pathname.endsWith("/")) {
    const index = join(candidate, "index.html");
    return existsSync(index) ? index : `${candidate}.html`;
  }
  if (existsSync(candidate)) return candidate;
  return `${candidate}.html`;
}

function checkReference(reference, sourceURL, sourceFile) {
  const value = reference.trim().replaceAll("&amp;", "&");
  if (!value || value.startsWith("#") || /^(?:data|mailto|tel|javascript):/i.test(value)) return;

  let url;
  try {
    url = new URL(value, `${origin}${sourceURL}`);
  } catch {
    failures.push(`${sourceFile}: invalid URL ${JSON.stringify(reference)}`);
    return;
  }
  if (url.origin !== origin) return;
  if (!url.pathname.startsWith(base)) {
    failures.push(`${sourceFile}: internal URL escapes ${base}: ${url.pathname}`);
    return;
  }
  const target = artifactPath(url.pathname);
  if (!target || !existsSync(target)) {
    failures.push(`${sourceFile}: missing target for ${url.pathname}`);
  }
}

if (!existsSync(root)) throw new Error(`missing build output: ${root}`);

const files = await filesBelow(root);
const htmlFiles = files.filter((path) => extname(path) === ".html");
if (htmlFiles.length === 0) failures.push("build contains no HTML pages");

for (const path of htmlFiles) {
  const source = relative(root, path).split(sep).join("/");
  const url = pageURL(path);
  const html = await readFile(path, "utf8");
  const canonical = html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["']([^"']+)["']/i)
    ?? html.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\brel=["']canonical["']/i);
  if (!canonical || !canonical[1].startsWith(`${origin}${base}`)) {
    failures.push(`${source}: canonical URL is missing ${origin}${base}`);
  }
  for (const match of html.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)) {
    checkReference(match[1], url, source);
  }
  for (const match of html.matchAll(/\bsrcset=["']([^"']+)["']/gi)) {
    for (const item of match[1].split(",")) checkReference(item.trim().split(/\s+/, 1)[0], url, source);
  }
}

for (const path of files.filter((entry) => extname(entry) === ".css")) {
  const source = relative(root, path).split(sep).join("/");
  const css = await readFile(path, "utf8");
  for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) {
    checkReference(match[1], `${base}${source}`, source);
  }
}

for (const required of ["index.html", "label/index.html", "image/index.html", "model/index.html", "blueprint/index.html", "formats/index.html", "tools/formats/index.html", "introduction/index.html", "favicon.svg", "og.png"]) {
  if (!existsSync(join(root, required))) failures.push(`missing required artifact: ${required}`);
}

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(`BUILT_SITE_OK ${htmlFiles.length} pages under ${base}`);
