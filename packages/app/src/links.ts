// App Link routing for https://inkless.sh/... URLs.
// Decodes share links (#d=...) and format links (#format=...) using the shared
// core helpers so tapping a link from an assistant opens the label right away.
import {
  decodeShare,
  fillFormat,
  getFormat,
  normalizeDesign,
  readShareHash,
  type Design,
  type Format,
  type PrinterId,
} from "inkless";
import type { Tool } from "@inkless/console";

const ALLOWED_HOSTS = new Set(["inkless.sh", "www.inkless.sh"]);

export type ParsedAppUrl = {
  tool: Tool;
  hash: string;
  share: { design?: string; format?: string; printer?: string };
};

export type ResolvedAppLink = {
  tool: Tool;
  design?: Design;
};

/** Parse an incoming https://inkless.sh URL into tool and share parameters. */
export function parseAppUrl(rawUrl: string): ParsedAppUrl | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  const isWeb = (url.protocol === "https:" || url.protocol === "http:") && ALLOWED_HOSTS.has(url.hostname.toLowerCase());
  const isCustom = url.protocol === "inkless:";
  if (!isWeb && !isCustom) return null;

  const segments = (isCustom ? [url.hostname, ...url.pathname.split("/")] : url.pathname.split("/"))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const first = segments[0];
  let tool: Tool;
  if (first === "image") tool = "image";
  else if (first === "blueprint") tool = "blueprint";
  else if (!first || first === "label") tool = "label";
  else return null;

  // Prefer hash (#d=... or #format=...), fall back to query string if hash is empty.
  const fromHash = readShareHash(url.hash);
  const fromQuery = readShareHash(url.search.replace(/^\?/, "#"));
  const share = {
    ...(fromQuery.design && { design: fromQuery.design }),
    ...(fromQuery.format && { format: fromQuery.format }),
    ...(fromQuery.printer && { printer: fromQuery.printer }),
    ...fromHash,
  };

  return { tool, hash: url.hash, share };
}

/** Decode a parsed inkless.sh URL into a ready Design (if it carries one) and target tool. */
export async function resolveAppLink(
  rawUrl: string,
  loadSavedFormats?: () => Promise<Format[]>,
): Promise<ResolvedAppLink | null> {
  const parsed = parseAppUrl(rawUrl);
  if (!parsed) return null;

  const { share } = parsed;
  if (share.design) {
    const design = normalizeDesign(await decodeShare(share.design));
    return { tool: "label", design };
  }

  if (share.format) {
    const saved = loadSavedFormats ? await loadSavedFormats().catch(() => []) : [];
    const format = getFormat(share.format) ?? saved.find((f) => f.id === share.format);
    if (!format) throw new Error(`There is no format called ${share.format}`);
    const requested = share.printer as PrinterId | undefined;
    const printer = requested && format.printers.includes(requested) ? requested : format.printers[0];
    return { tool: "label", design: fillFormat(format, {}, { printer }) };
  }

  return { tool: parsed.tool };
}
