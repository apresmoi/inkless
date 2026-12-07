// @ts-check
// Share links: a whole design packed into the URL hash (deflate, base64url), so
// an agent can hand a person a console link with the label already in it.

export const SITE_URL = "https://inkless.sh";

/** Push bytes through a CompressionStream or DecompressionStream. */
async function through(bytes, stream) {
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

const toBase64Url = (bytes) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromBase64Url = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** A design as a short URL-safe string. */
export async function encodeShare(design) {
  return toBase64Url(await through(new TextEncoder().encode(JSON.stringify(design)), new CompressionStream("deflate-raw")));
}

/** The design inside a string from encodeShare. Throws when it is damaged. */
export async function decodeShare(text) {
  try {
    return JSON.parse(new TextDecoder().decode(await through(fromBase64Url(text), new DecompressionStream("deflate-raw"))));
  } catch {
    throw new Error("this link does not hold a label; it may be cut short");
  }
}

/** The website's label designer with this design loaded. */
export async function shareLink(design, site = SITE_URL) {
  return `${site.replace(/\/$/, "")}/label/#d=${await encodeShare(design)}`;
}

/**
 * What a console URL hash asks for:
 *   #d=<design>      a design packed by encodeShare (what the console's Copy link makes)
 *   #j=<json>        a design as plain JSON, percent-encoded: what a chat assistant can write by hand
 *   #text=<words>    just words; the console fits them to the label (\n makes a new line)
 *   #format=<id>     start from a label format
 * plus &printer=pm290|hp6|jd166.
 * @returns {{ design?: string, json?: string, text?: string, format?: string, printer?: string }}
 */
export function readShareHash(hash) {
  const params = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  const pick = (key, as = key) => (params.get(key) ? { [as]: params.get(key) } : {});
  return { ...pick("d", "design"), ...pick("j", "json"), ...pick("text"), ...pick("format"), ...pick("printer") };
}

/**
 * A design from a hand-written #j= link. Throws a plain sentence when the JSON is not a design.
 * @param {string} json
 */
export function designFromJson(json) {
  let design;
  try {
    design = JSON.parse(json);
  } catch {
    throw new Error("this link's label is not valid JSON; it may be cut short");
  }
  if (!design || typeof design !== "object" || !Array.isArray(design.pages)) throw new Error("this link's JSON is not a label design (it needs pages)");
  return design;
}

/** Links that open a new ChatGPT or Claude chat with this message already typed in. */
export const askLinks = (prompt) => ({
  chatgpt: `https://chatgpt.com/?q=${encodeURIComponent(prompt)}`,
  claude: `https://claude.ai/new?q=${encodeURIComponent(prompt)}`,
});
