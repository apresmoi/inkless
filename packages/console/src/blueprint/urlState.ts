// Blueprint settings in the page address, as short as possible: only values
// that differ from the defaults, one letter per setting, "_" between them.
//   ?b=mu_s150_p1.5_dr  ->  unfold, 150 mm, 1.2 -> 1.5 mm pen, the rocket demo
import { decodeBuild, encodeBuild } from "inkless/blueprint";
import type { BlueprintSettings, BuildDoc, LabelId } from "inkless";

export type BlueprintState = BlueprintSettings & { demo: string };

export const DEFAULTS: BlueprintState = {
  method: "slotted", fill: "ribs", sizeMm: 120, sizeBy: "largest", penMm: 1.2, label: "roll",
  slicesX: 2, slicesY: 2, layers: 8, fins: 6, rings: 2, faces: 0, ribSpacingMm: 8, join: "edge", demo: "duck",
};

const PARAM = "b";
type Key = keyof BlueprintState;
// One letter per setting; words become one letter too.
const CODES: [Key, string, Record<string, string>?][] = [
  ["method", "m", { slotted: "s", stacked: "k", radial: "r", unfold: "u", panels: "p" }],
  ["fill", "f", { outline: "o", solid: "s", ribs: "r" }],
  ["sizeBy", "b", { largest: "l", height: "h" }],
  ["label", "l", { roll: "r", "48x48": "q", "48x30": "w", hp6: "h" } satisfies Record<LabelId, string>],
  ["demo", "d", { duck: "d", rocket: "r", chair: "c", dino: "n", vase: "v" }],
  ["join", "j", { edge: "e", cut: "c" }],
  ["sizeMm", "s"], ["penMm", "p"], ["slicesX", "x"], ["slicesY", "y"], ["layers", "n"],
  ["fins", "i"], ["rings", "r"], ["faces", "c"], ["ribSpacingMm", "g"],
];

export function encodeBlueprint(state: BlueprintState): string {
  return CODES.flatMap(([key, code, words]) => {
    const value = state[key];
    if (value === undefined || value === DEFAULTS[key]) return [];
    return [`${code}${words ? words[String(value)] ?? "" : value}`];
  }).filter((t) => t.length > 1).join("_");
}

export function decodeBlueprint(text: string | null): BlueprintState {
  const state = { ...DEFAULTS } as Record<string, unknown>;
  for (const token of (text ?? "").split("_")) {
    const entry = CODES.find(([, code]) => code === token[0]);
    if (!entry || token.length < 2) continue;
    const [key, , words] = entry;
    const raw = token.slice(1);
    if (words) {
      const word = Object.keys(words).find((w) => words[w] === raw);
      if (word) state[key] = word;
    } else if (Number.isFinite(Number(raw))) state[key] = Number(raw);
  }
  return state as BlueprintState;
}

/** Settings from the current address (defaults when there is none). */
export const readBlueprintFromUrl = () => decodeBlueprint(typeof location === "undefined" ? null : new URLSearchParams(location.search).get(PARAM));

/** A model from the glyphcss/polycss list goes in its own parameter, ?m=<id>. */
export const readModelIdFromUrl = () => (typeof location === "undefined" ? null : new URLSearchParams(location.search).get("m"));

/** Shapes you built go in their own parameter, ?k=1.<base64url> (or legacy raw JSON), so a link can carry them. */
export function readBuildFromUrl(): BuildDoc | null {
  if (typeof location === "undefined") return null;
  return decodeBuild(new URLSearchParams(location.search).get("k"));
}

/** Put the settings (and a listed model's id, or the shapes you built) in the address without adding a history entry. */
export function writeBlueprintToUrl(state: BlueprintState, modelId: string | null = null, build: BuildDoc | null = null) {
  if (typeof location === "undefined") return;
  const url = new URL(location.href);
  const encoded = encodeBlueprint(state);
  if (encoded) url.searchParams.set(PARAM, encoded);
  else url.searchParams.delete(PARAM);
  if (modelId) url.searchParams.set("m", modelId);
  else url.searchParams.delete("m");
  if (build) url.searchParams.set("k", encodeBuild(build));
  else url.searchParams.delete("k");
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}
