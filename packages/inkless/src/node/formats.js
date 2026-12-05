// @ts-check
// Saved label formats live in ~/.inkless/formats/<id>.json, next to the built-in library.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getFormat, validateFormat } from "../core/formats/index.js";
import { inklessHome } from "./console/paths.js";

export const formatsDir = () => join(inklessHome(), "formats");

/** Every saved format; files that no longer validate are skipped. */
export async function savedFormats(dir = formatsDir()) {
  const names = await readdir(dir).catch(() => []);
  const formats = [];
  for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
    try {
      formats.push(validateFormat({ ...JSON.parse(await readFile(join(dir, name), "utf8")), saved: true }));
    } catch {
      // a broken file should not hide the others
    }
  }
  return formats;
}

/** Save (or replace) a format. Built-in ids are taken. */
export async function saveFormat(input, dir = formatsDir()) {
  const format = validateFormat({ ...input, saved: true });
  if (getFormat(format.id)) throw new Error(`${format.id} is a built-in format; save it under another name`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${format.id}.json`), `${JSON.stringify(format, null, 2)}\n`);
  return format;
}

/** A built-in or saved format by id. Throws with the ids there are. */
export async function findFormat(id, dir = formatsDir()) {
  const saved = await savedFormats(dir);
  const found = getFormat(id) ?? saved.find((f) => f.id === id);
  if (!found) throw new Error(`no format "${id}"; see the list with: inkless formats`);
  return found;
}
