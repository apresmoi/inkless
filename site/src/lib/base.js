// Astro's BASE_URL is not guaranteed to carry a trailing slash across
// versions/configs — normalize once so every internal link joins cleanly
// regardless (this site is served from the domain root).
export const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

export function withBase(path) {
  const clean = path.startsWith("/") ? path : `/${path}`;
  return `${BASE}${clean}`;
}
