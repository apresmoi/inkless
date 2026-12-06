// Builds src/blueprint/models.json: every model glyphcss.com and polycss.com
// host, with its credit. The models stay on those sites; inkless fetches one
// only when it is picked. Each model is opened once here, and any the
// blueprint cannot read is left out.
//   npx tsx scripts/model-index.mts ../../../glyphcss ../../../polycss
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadModel } from "inkless/blueprint";

const SITES = [
  { name: "glyphcss", url: "https://glyphcss.com", list: "website/src/features/gallery/data/presetList.ts" },
  { name: "polycss", url: "https://polycss.com", list: "website/src/components/GalleryWorkbench/presets/presetList.ts" },
];
const [glyphRepo, polyRepo] = process.argv.slice(2);
if (!glyphRepo || !polyRepo) throw new Error("usage: model-index.mts <glyphcss checkout> <polycss checkout>");

type Row = { id: string; label: string; category: string; kind: string; path: string; sites: number[]; credit?: { by: string; license?: string; url?: string } };
const byPath = new Map<string, Row>();
for (const [i, repo] of [glyphRepo, polyRepo].entries()) {
  const { PRESETS } = await import(resolve(repo, SITES[i].list));
  for (const p of PRESETS) {
    if (p.kind === "primitive" || !p.url) continue;
    const known = byPath.get(p.url);
    if (known) { known.sites.push(i); continue; }
    const a = p.attribution;
    byPath.set(p.url, {
      id: p.id, label: p.label, category: p.category, kind: p.kind, path: p.url, sites: [i],
      ...(a && { credit: { by: a.creator, ...(a.license && { license: a.license }), ...(a.sourceUrl && { url: a.sourceUrl }) } }),
    });
  }
}

const models: Row[] = [];
const left: string[] = [];
for (const row of byPath.values()) {
  try {
    const response = await fetch(SITES[row.sites[0]].url + row.path);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    loadModel(decodeURIComponent(row.path.split("/").pop()!), new Uint8Array(await response.arrayBuffer()));
    models.push(row);
  } catch (e) {
    left.push(`${row.label}: ${(e as Error).message}`);
  }
}
models.sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));
const out = new URL("../src/blueprint/models.json", import.meta.url);
writeFileSync(out, JSON.stringify({ sites: SITES.map(({ name, url }) => ({ name, url })), models }) + "\n");
console.log(`${models.length} models, ${left.length} left out`);
for (const line of left) console.log(`  left out ${line}`);
