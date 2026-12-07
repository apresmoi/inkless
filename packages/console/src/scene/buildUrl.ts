// Shared URL helpers for custom 3D builds (?k=1.<base64url> or legacy raw JSON),
// used by both Model Studio and Blueprint without coupling the two feature folders.
import { decodeBuild, encodeBuild } from "inkless/blueprint";
import type { BuildDoc } from "inkless";

const BUILD_PARAM = "k";

/** Read a custom 3D build from the current address (?k=...). */
export function readBuildFromUrl(): BuildDoc | null {
  if (typeof location === "undefined") return null;
  return decodeBuild(new URLSearchParams(location.search).get(BUILD_PARAM));
}

/** Set or remove the ?k= parameter on a URL object. */
export function setBuildParam(url: URL, build: BuildDoc | null): void {
  if (build) url.searchParams.set(BUILD_PARAM, encodeBuild(build));
  else url.searchParams.delete(BUILD_PARAM);
}

/** Update ?k= in the current address without adding a history entry. */
export function writeBuildToUrl(build: BuildDoc | null): void {
  if (typeof location === "undefined") return;
  const url = new URL(location.href);
  setBuildParam(url, build);
  if (url.href !== location.href) history.replaceState(history.state, "", url);
}

/** Build a shareable /model/?k=... link for a custom 3D build. */
export function buildShareUrl(build: BuildDoc, origin = typeof location !== "undefined" ? location.origin : ""): string {
  return `${origin}/model/?${BUILD_PARAM}=${encodeBuild(build)}`;
}
