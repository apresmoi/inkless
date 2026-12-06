// One search box for every model: the built-in demos plus the models
// glyphcss.com and polycss.com host. The list loads on first use; a model's
// file is fetched from those sites only when it is picked.
import { useEffect, useMemo, useRef, useState } from "react";
import { loadModel } from "inkless/blueprint";
import type { Mesh } from "inkless";

export type GalleryModel = {
  id: string;
  label: string;
  category: string;
  kind: string;
  path: string;
  sites: number[];
  credit?: { by: string; license?: string; url?: string };
};
export type ModelIndex = { sites: { name: string; url: string }[]; models: GalleryModel[] };

let index: Promise<ModelIndex> | null = null;
/** The model list, fetched once and kept. */
export const modelIndex = () => (index ??= import("./models.json").then((m) => (m.default ?? m) as ModelIndex));

/** Fetch one model from the first site that has it. */
export async function fetchModel(entry: GalleryModel, list: ModelIndex, fetcher: typeof fetch = fetch): Promise<Mesh> {
  let last: unknown;
  for (const site of entry.sites) {
    try {
      const response = await fetcher(list.sites[site].url + entry.path);
      if (!response.ok) throw new Error(`${list.sites[site].name} answered ${response.status}`);
      return loadModel(decodeURIComponent(entry.path.split("/").pop()!), new Uint8Array(await response.arrayBuffer()));
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error(`could not fetch ${entry.label}`);
}

type Hit = { kind: "demo"; name: string } | { kind: "gallery"; entry: GalleryModel };

export function ModelSearch({ current, demos, busy, onDemo, onGallery, onOpenFile }: {
  current: string;
  demos: readonly string[];
  busy: boolean;
  onDemo: (name: string) => void;
  onGallery: (entry: GalleryModel, list: ModelIndex) => void;
  onOpenFile: () => void;
}) {
  const [query, setQuery] = useState<string | null>(null);
  const [list, setList] = useState<ModelIndex | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const open = query !== null;
  useEffect(() => {
    if (open && !list) modelIndex().then(setList, () => setList({ sites: [], models: [] }));
  }, [open, list]);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setQuery(null);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const hits = useMemo<Hit[]>(() => {
    const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const match = (text: string) => words.every((w) => text.toLowerCase().includes(w));
    const demoHits: Hit[] = demos.filter((name) => match(`${name} demo`)).map((name) => ({ kind: "demo", name }));
    const galleryHits: Hit[] = (list?.models ?? [])
      .filter((m) => words.length && match(`${m.label} ${m.category} ${m.credit?.by ?? ""}`))
      .slice(0, 40)
      .map((entry) => ({ kind: "gallery", entry }));
    return [...demoHits, ...galleryHits];
  }, [query, list, demos]);
  useEffect(() => setActive(0), [query]);
  const pick = (hit: Hit) => {
    setQuery(null);
    if (hit.kind === "demo") onDemo(hit.name);
    else if (list) onGallery(hit.entry, list);
  };
  const title = (name: string) => name[0].toUpperCase() + name.slice(1);
  return (
    <div className="model-search" ref={box}>
      <div className="model-row">
        <input type="search" role="combobox" aria-expanded={open} aria-controls="model-hits" aria-label="Search models"
          placeholder={busy ? "Loading…" : current} value={query ?? ""}
          onFocus={() => setQuery((q) => q ?? "")}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") { setQuery(null); event.currentTarget.blur(); }
            if (event.key === "ArrowDown") { event.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
            if (event.key === "ArrowUp") { event.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
            if (event.key === "Enter" && hits[active]) { pick(hits[active]); event.currentTarget.blur(); }
          }} />
        <button type="button" className="btn small" onClick={onOpenFile}>Open file</button>
      </div>
      {open && (
        <ul className="model-hits" id="model-hits" role="listbox" aria-label="Models">
          {hits.map((hit, i) => (
            <li key={hit.kind === "demo" ? `demo-${hit.name}` : hit.entry.path} role="option" aria-selected={i === active}
              className={i === active ? "on" : ""} onPointerDown={(event) => { event.preventDefault(); pick(hit); }} onPointerEnter={() => setActive(i)}>
              <span>{hit.kind === "demo" ? title(hit.name) : hit.entry.label}</span>
              <small>{hit.kind === "demo" ? "built in" : hit.entry.category}</small>
            </li>
          ))}
          {!query && <li className="note">{list ? `Type to search ${list.models.length} more from glyphcss and polycss` : "Loading the model list…"}</li>}
          {query && !hits.length && <li className="note">{list ? "No model by that name" : "Loading the model list…"}</li>}
        </ul>
      )}
    </div>
  );
}
