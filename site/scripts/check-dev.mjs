import ts from "typescript";
import { base } from "../site.config.mjs";

// A successful HTML response does not prove that a client-only island can load.
// Follow the URLs emitted by the running server, including optimized dependencies.
// Default: a tool page, since the console is the site's client island.
const pageURL = new URL(process.argv[2] ?? `http://127.0.0.1:4325${base.replace(/\/$/, "")}/label/`);
const queue = [];
const visited = new Set();
const failures = [];

function enqueue(reference, owner) {
  if (!reference.startsWith(".") && !reference.startsWith("/") && !reference.startsWith("http")) return;
  const url = new URL(reference, owner);
  if (url.origin === pageURL.origin) queue.push(url.href);
}

function imports(source, owner) {
  const file = ts.createSourceFile(owner, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      enqueue(node.moduleSpecifier.text, owner);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      enqueue(node.arguments[0].text, owner);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

async function fetchSource(url, contentType) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.includes(contentType)) {
    throw new Error(`${response.status} ${type || "no content type"}: ${url}`);
  }
  return response.text();
}

const html = await fetchSource(pageURL.href, "text/html");
const islands = [...html.matchAll(/<astro-island\b[^>]*>/gi)];
if (!islands.length) throw new Error(`No client islands found at ${pageURL}`);
for (const [tag] of islands) {
  for (const match of tag.matchAll(/\b(?:component-url|renderer-url|before-hydration-url)="([^"]+)"/gi)) {
    enqueue(match[1].replaceAll("&amp;", "&"), pageURL);
  }
}
for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  if (!/\btype="module"/i.test(match[1])) continue;
  const src = match[1].match(/\bsrc="([^"]+)"/i);
  if (src) enqueue(src[1].replaceAll("&amp;", "&"), pageURL);
  else imports(match[2], pageURL.href);
}

while (queue.length) {
  const url = queue.shift();
  if (visited.has(url)) continue;
  visited.add(url);
  try {
    imports(await fetchSource(url, "javascript"), url);
  } catch (error) {
    failures.push(error.message);
  }
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`DEV_MODULES_OK ${visited.size} JavaScript modules for ${pageURL}`);
